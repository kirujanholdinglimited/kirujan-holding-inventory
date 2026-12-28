-- Year-end figures from accounts already filed. The dashboard starts the next year from closing_balance.
create table if not exists public.filed_accounts (
  tax_year text primary key check (tax_year ~ '^\d{4}-\d{4}$'),
  closing_balance numeric not null,
  turnover numeric, cost_of_sales numeric, other_costs numeric, profit numeric,
  equipment numeric, loss_carried_forward numeric, directors_loan numeric,
  filed_on date, notes text, created_at timestamptz not null default now()
);
alter table public.filed_accounts enable row level security;
revoke all on public.filed_accounts from anon, authenticated;
grant select, insert, update on public.filed_accounts to authenticated;
grant all on public.filed_accounts to service_role;
create policy owner_only on public.filed_accounts for all to authenticated using ((select private.is_owner())) with check ((select private.is_owner()));
