-- Evaluate the row itself so INSERT ... RETURNING can see newly created
-- customers within the same statement.
drop policy if exists customers_read on public.customers;
create policy customers_read on public.customers for select to authenticated
using (
  public.is_company_member(company_id)
  and (created_by = auth.uid() or public.has_invoice_admin_visibility(company_id))
);

drop policy if exists customers_update on public.customers;
create policy customers_update on public.customers for update to authenticated
using (
  public.has_company_role(company_id, array['OWNER','ADMIN','OPERATIONS','FINANCE']::public.company_role[])
  and (created_by = auth.uid() or public.has_invoice_admin_visibility(company_id))
)
with check (
  public.has_company_role(company_id, array['OWNER','ADMIN','OPERATIONS','FINANCE']::public.company_role[])
  and (created_by = auth.uid() or public.has_invoice_admin_visibility(company_id))
);
