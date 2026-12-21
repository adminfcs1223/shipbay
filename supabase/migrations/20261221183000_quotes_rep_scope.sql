-- Sales reps see only their own quotes/deals (Derek, 2026-12-21): admins and staff see every quote; a shipbay_sales rep sees
-- quotes they created, quotes on a client assigned to them in Client settings, and quotes on a lead assigned to them.
alter policy shipbay_all_quotes on quotes
  using (exists (select 1 from profiles p where p.id = auth.uid() and p.role in ('shipbay_admin','shipbay_staff'))
     or (is_shipbay() and (created_by = auth.uid()
        or exists (select 1 from orgs o where o.id = quotes.org_id and o.sales_rep_id = auth.uid())
        or exists (select 1 from sales_leads l where l.id = quotes.lead_id and l.assigned_to = auth.uid()))))
  with check (is_shipbay());
