-- Amazon subscription and storage charges go into Expenses by themselves.
create table if not exists public.amazon_charges (
  charge_key text primary key,
  item text not null,
  charged_on date not null,
  amount numeric not null, -- positive = Amazon charged, negative = Amazon gave back
  expense_id bigint,
  outcome text,            -- null = not sorted yet
  created_at timestamptz not null default now()
);
alter table public.amazon_charges enable row level security;
revoke all on public.amazon_charges from anon, authenticated;
grant select on public.amazon_charges to authenticated;
create policy owner_read on public.amazon_charges for select to authenticated using ((select private.is_owner()));
grant all on public.amazon_charges to service_role;

create or replace function public.amazon_ingest_charge(j jsonb) returns text
language plpgsql set search_path to '' as $$
begin
  insert into public.amazon_charges (charge_key, item, charged_on, amount)
  values (j->>'charge_key', j->>'item', ((j->>'posted_at')::timestamptz at time zone 'Europe/London')::date, (j->>'amount')::numeric)
  on conflict (charge_key) do nothing;
  return 'ok';
end $$;

create or replace function public.amazon_sort_charges() returns integer
language plpgsql set search_path to '' as $$
declare r record; v_id bigint; v_n int := 0; v_year text; v_from date; v_start int;
begin
  perform pg_advisory_xact_lock(981004);
  -- Never touches anything before 5 April 2026: earlier years were entered by hand.
  select greatest((start_from at time zone 'Europe/London')::date, date '2026-04-05') into v_from from public.amazon_sync_state where id=1;
  for r in select item, charged_on, sum(amount) amt, array_agg(charge_key) keys from public.amazon_charges
            where outcome is null and charged_on >= v_from group by item, charged_on order by charged_on, item loop
    v_id := null;
    v_start := extract(year from r.charged_on)::int - (case when to_char(r.charged_on,'MMDD') >= '0406' then 0 else 1 end);
    v_year := v_start || '-' || (v_start+1);
    if r.amt > 0 then
      -- Already typed in by hand? Then leave it alone.
      select e.id into v_id from public.expenses e where lower(e.item)=lower(r.item) and e.shop ilike '%amazon%' and e.amount=r.amt
        and e.expense_date between r.charged_on-3 and r.charged_on+3
        and not exists (select 1 from public.amazon_charges c where c.expense_id=e.id)
        order by abs(e.expense_date-r.charged_on), e.id limit 1;
      if v_id is not null then
        update public.amazon_charges set expense_id=v_id, outcome='already there' where charge_key=any(r.keys);
      else
        insert into public.expenses (expense_date,item,shop,amount,operational_category,accounting_category,tax_year,payment_method,is_allowable,is_capital,tax_treatment,notes)
        values (r.charged_on,r.item,'Amazon',r.amt,'Amazon Fees','Platform Fees',v_year,'Business Bank',true,false,'revenue_allowable','Added automatically from Amazon') returning id into v_id;
        update public.amazon_charges set expense_id=v_id, outcome='added' where charge_key=any(r.keys);
        v_n := v_n+1;
      end if;
    elsif r.amt < 0 then
      -- Money back: take it off the latest matching fee in the same tax year.
      select e.id into v_id from public.expenses e where lower(e.item)=lower(r.item) and e.shop ilike '%amazon%' and e.tax_year=v_year
        and e.expense_date<=r.charged_on and e.amount>=-r.amt order by e.expense_date desc, e.id desc limit 1;
      if v_id is not null then
        update public.expenses set amount=amount+r.amt, notes=concat_ws('. ',nullif(notes,''),
          format('Amazon gave back £%s on %s', to_char(-r.amt,'FM999990.00'), to_char(r.charged_on,'DD Mon YYYY'))) where id=v_id;
        update public.amazon_charges set expense_id=v_id, outcome='taken off' where charge_key=any(r.keys);
        v_n := v_n+1;
      end if;
    else
      update public.amazon_charges set outcome='cancelled out' where charge_key=any(r.keys);
    end if;
  end loop;
  return v_n;
end $$;
revoke all on function public.amazon_ingest_charge(jsonb), public.amazon_sort_charges() from public, anon, authenticated;
grant execute on function public.amazon_ingest_charge(jsonb), public.amazon_sort_charges() to service_role;
