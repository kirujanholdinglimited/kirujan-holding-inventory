-- Losses saved from earlier years, and whether each year uses them. A year with no row uses them.
create table if not exists public.loss_choices (
  tax_year text primary key check (tax_year ~ '^\d{4}-\d{4}$'),
  use_saved_losses boolean not null default true,
  notes text, created_at timestamptz not null default now()
);
alter table public.loss_choices enable row level security;
revoke all on public.loss_choices from anon, authenticated;
grant select, insert, update on public.loss_choices to authenticated;
grant all on public.loss_choices to service_role;
create policy owner_only on public.loss_choices for all to authenticated using ((select private.is_owner())) with check ((select private.is_owner()));
insert into public.loss_choices (tax_year, use_saved_losses, notes)
values ('2025-2026', false, 'Keep the 548 loss from 2024-2025 for 2026-2027.')
on conflict (tax_year) do nothing;

-- Starts from the last filed year before p_fy_label and rolls the loss forward one year at a time.
create or replace function public.dashboard_saved_losses(p_fy_label text)
returns table(brought_forward numeric, use_saved_losses boolean)
language plpgsql stable set search_path = public
as $$
declare
  v_target int := split_part(p_fy_label, '-', 1)::int;
  v_year int;
  v_loss numeric := 0;
  v_result numeric;
  v_label text;
begin
  select split_part(f.tax_year, '-', 1)::int, coalesce(f.loss_carried_forward, 0) into v_year, v_loss
  from public.filed_accounts f
  where split_part(f.tax_year, '-', 1)::int < v_target
  order by f.tax_year desc limit 1;

  if v_year is not null then
    for y in v_year + 1 .. v_target - 1 loop
      v_label := y::text || '-' || (y + 1)::text;
      select coalesce(sum(m.profit_loss), 0) into v_result from public.dashboard_monthly_performance(v_label) m;
      if v_result < 0 then
        v_loss := v_loss - v_result;
      elsif coalesce((select c.use_saved_losses from public.loss_choices c where c.tax_year = v_label), true) then
        v_loss := v_loss - least(v_loss, v_result);
      end if;
    end loop;
  end if;

  return query select round(coalesce(v_loss, 0), 2),
    coalesce((select c.use_saved_losses from public.loss_choices c where c.tax_year = p_fy_label), true);
end;
$$;
revoke all on function public.dashboard_saved_losses(text) from public, anon;
grant execute on function public.dashboard_saved_losses(text) to authenticated, service_role;
