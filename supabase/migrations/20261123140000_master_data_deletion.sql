-- Allow privileged users to remove unused company-owned master records.
-- Existing foreign keys prevent deleting records referenced by shipments,
-- invoices, charges, or other master records.
do $$
declare
  table_name text;
begin
  foreach table_name in array array['customers', 'vendors', 'ports', 'services', 'branches', 'tax_rates'] loop
    execute format('drop policy if exists %I on public.%I', table_name || '_delete', table_name);
    execute format('create policy %I on public.%I for delete to authenticated using (public.has_invoice_admin_visibility(company_id))', table_name || '_delete', table_name);
    execute format('grant delete on public.%I to authenticated', table_name);
  end loop;
end $$;

create function public.prevent_last_active_branch_delete() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if old.active then
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(old.company_id::text || ':active-branches', 0));
    if not exists (select 1 from public.branches where company_id = old.company_id and id <> old.id and active) then
      raise exception using errcode = '23503', message = 'LAST_ACTIVE_BRANCH';
    end if;
  end if;
  return old;
end;
$$;

create trigger prevent_last_active_branch_delete before delete on public.branches
for each row execute function public.prevent_last_active_branch_delete();
