-- Customers without a recorded creator are accessible only to company owners
-- and administrators. All other customers are accessible to their creator too.
create or replace function public.can_view_customer(target_customer_id uuid, target_company_id uuid)
returns boolean
language sql stable security definer set search_path = '' as $$
  select public.is_company_member(target_company_id) and exists (
    select 1 from public.customers customer
    where customer.id = target_customer_id and customer.company_id = target_company_id
      and (customer.created_by = auth.uid()
        or public.has_invoice_admin_visibility(target_company_id))
  );
$$;
