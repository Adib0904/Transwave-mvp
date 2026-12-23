-- Preserve known historical ownership before restricting customer access.
alter table public.customers add column created_by uuid;

update public.customers customer
set created_by = creation.actor_user_id
from (
  select distinct on (company_id, entity_id) company_id, entity_id, actor_user_id
  from public.audit_logs
  where entity_type = 'customers' and action = 'CUSTOMERS_CREATED'
  order by company_id, entity_id, created_at, id
) creation
where customer.company_id = creation.company_id and customer.id = creation.entity_id;

alter table public.customers alter column created_by set default auth.uid();

create index customers_company_creator_idx on public.customers(company_id, created_by);

create or replace function public.can_view_customer(target_customer_id uuid, target_company_id uuid)
returns boolean
language sql stable security definer set search_path = '' as $$
  select public.is_company_member(target_company_id) and exists (
    select 1 from public.customers customer
    where customer.id = target_customer_id and customer.company_id = target_company_id
      and (customer.created_by is null or customer.created_by = auth.uid()
        or public.has_invoice_admin_visibility(target_company_id))
  );
$$;

revoke all on function public.can_view_customer(uuid, uuid) from public;
grant execute on function public.can_view_customer(uuid, uuid) to authenticated;

drop policy if exists customers_read on public.customers;
create policy customers_read on public.customers for select to authenticated
using (public.can_view_customer(id, company_id));

drop policy if exists customers_insert on public.customers;
create policy customers_insert on public.customers for insert to authenticated
with check (created_by = auth.uid() and public.has_company_role(company_id, array['OWNER','ADMIN','OPERATIONS','FINANCE']::public.company_role[]));

drop policy if exists customers_update on public.customers;
create policy customers_update on public.customers for update to authenticated
using (public.can_view_customer(id, company_id) and public.has_company_role(company_id, array['OWNER','ADMIN','OPERATIONS','FINANCE']::public.company_role[]))
with check (public.can_view_customer(id, company_id) and public.has_company_role(company_id, array['OWNER','ADMIN','OPERATIONS','FINANCE']::public.company_role[]));

create function public.prevent_customer_creator_change() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.created_by is distinct from old.created_by then
    raise exception using errcode = '42501', message = 'CUSTOMER_CREATOR_LOCKED';
  end if;
  return new;
end;
$$;

create trigger lock_customer_creator before update on public.customers
for each row execute function public.prevent_customer_creator_change();

-- Job creation RPCs run with elevated privileges. Validate the customer at the
-- table boundary as well, including direct writes and similar-job creation.
create function public.check_job_customer_access() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'UPDATE' and new.customer_id = old.customer_id and new.company_id = old.company_id then
    return new;
  end if;
  if auth.uid() is not null and not public.can_view_customer(new.customer_id, new.company_id) then
    raise exception using errcode = '42501', message = 'CUSTOMER_ACCESS_DENIED';
  end if;
  return new;
end;
$$;

create trigger check_job_customer_access before insert or update of customer_id, company_id on public.jobs
for each row execute function public.check_job_customer_access();

-- Keep job details and their dependent records consistent with customer access.
create or replace function public.can_view_job(target_job_id uuid, target_company_id uuid)
returns boolean
language sql stable security definer set search_path = '' as $$
  select public.is_company_member(target_company_id)
    and exists (
      select 1 from public.jobs job_record
      where job_record.id = target_job_id and job_record.company_id = target_company_id
        and public.can_view_customer(job_record.customer_id, target_company_id)
        and (
          public.has_invoice_admin_visibility(target_company_id)
          or job_record.created_by = auth.uid()
          or not exists (
            select 1 from public.invoices invoice_record
            where invoice_record.job_id = target_job_id
              and invoice_record.company_id = target_company_id
              and invoice_record.created_by <> auth.uid()
          )
        )
    );
$$;
