-- Decides what happened to refunded items from Amazon's own returns and removals reports.
-- Does nothing until those reports have been read at least once (amazon_sync_state.returns_synced_at).
alter table public.amazon_sync_state add column if not exists returns_synced_at timestamptz, add column if not exists returns_error text;
alter table public.amazon_order_items add column if not exists auto_action boolean not null default false;

create table if not exists public.amazon_returns (
  return_key text primary key, amazon_order_id text not null, asin text, sku text, quantity int not null,
  returned_at timestamptz not null, disposition text, status text, reason text, updated_at timestamptz not null default now());
create index if not exists amazon_returns_order_idx on public.amazon_returns(amazon_order_id);
create table if not exists public.amazon_removals (
  removal_key text primary key, removal_id text not null, order_type text, order_status text, sku text, disposition text,
  requested_at timestamptz not null, shipped int not null default 0, disposed int not null default 0, fee numeric not null default 0,
  used int not null default 0, updated_at timestamptz not null default now());
create index if not exists amazon_removals_sku_idx on public.amazon_removals(sku);

alter table public.amazon_returns enable row level security;
alter table public.amazon_removals enable row level security;
create policy owner_read on public.amazon_returns for select to authenticated using ((select private.is_owner()));
create policy owner_read on public.amazon_removals for select to authenticated using ((select private.is_owner()));
revoke all on public.amazon_returns, public.amazon_removals from anon, authenticated;
grant select on public.amazon_returns, public.amazon_removals to authenticated;
grant all on public.amazon_returns, public.amazon_removals to service_role;

create trigger amazon_returns_asin before insert or update of asin on public.amazon_returns for each row execute function public.amazon_use_catalogue_asin();

create or replace function public.amazon_ingest_return(j jsonb) returns text
language plpgsql set search_path to '' as $function$
begin
  insert into public.amazon_returns(return_key,amazon_order_id,asin,sku,quantity,returned_at,disposition,status,reason)
  values (coalesce(nullif(j->>'license-plate-number',''), concat_ws('|', j->>'order-id', j->>'sku', j->>'return-date')), j->>'order-id', j->>'asin', j->>'sku',
          coalesce(nullif(j->>'quantity','')::int,1), (j->>'return-date')::timestamptz, upper(j->>'detailed-disposition'), j->>'status', j->>'reason')
  on conflict (return_key) do update set disposition=excluded.disposition, status=excluded.status, quantity=excluded.quantity, updated_at=now();
  return 'ok';
end $function$;

create or replace function public.amazon_ingest_removal(j jsonb) returns text
language plpgsql set search_path to '' as $function$
begin
  insert into public.amazon_removals(removal_key,removal_id,order_type,order_status,sku,disposition,requested_at,shipped,disposed,fee)
  values (concat_ws('|', j->>'order-id', j->>'sku', j->>'disposition'), j->>'order-id', j->>'order-type', j->>'order-status', j->>'sku', j->>'disposition', (j->>'request-date')::timestamptz,
          coalesce(nullif(j->>'shipped-quantity','')::int,0), coalesce(nullif(j->>'disposed-quantity','')::int,0), coalesce(nullif(j->>'removal-fee','')::numeric,0))
  on conflict (removal_key) do update set order_status=excluded.order_status, shipped=excluded.shipped, disposed=excluded.disposed, fee=excluded.fee, updated_at=now();
  return 'ok';
end $function$;

-- One refunded order. Returns the action taken, or null when nothing changed.
create or replace function public.amazon_decide_refund(p_id text) returns text
language plpgsql set search_path to 'pg_catalog','public' as $function$
declare i public.amazon_order_items; v_back int; v_good int; v_last timestamptz; m public.amazon_removals; v_action text; v_fee numeric; v_ids uuid[]; v_today date := (now() at time zone 'Europe/London')::date;
begin
  perform pg_advisory_xact_lock(981003);
  select * into i from public.amazon_order_items where order_item_id=p_id for update;
  if not found or i.refund_cost is null or i.return_action is not null or i.reimbursed is not null then return null; end if;
  -- Leave the odd ones (partly refunded, quantity changed) for a person.
  if i.state='needs_review' and i.review_reason not like 'Customer refunded, return cost%' then return null; end if;

  select coalesce(sum(quantity),0), coalesce(sum(quantity) filter (where disposition='SELLABLE' or status ilike 'Repackaged Success%'),0), max(returned_at)
    into v_back, v_good, v_last from public.amazon_returns where amazon_order_id=i.amazon_order_id and asin=i.asin;

  if v_good >= i.quantity then
    v_action := 'back_on_sale';
  elsif v_back >= i.quantity and v_good = 0 then
    select * into m from public.amazon_removals r where r.sku=i.sku and r.disposition ilike 'Unsellable' and r.requested_at >= v_last - interval '1 day'
       and ((r.order_type ilike 'Return' and r.shipped - r.used >= i.quantity) or (r.order_type ilike 'Dispos%' and r.disposed - r.used >= i.quantity))
     order by r.requested_at, r.removal_key limit 1 for update;
    if found then
      v_action := case when m.order_type ilike 'Return' then 'returned_to_me' else 'damaged' end;
      v_fee := round(m.fee * i.quantity / greatest(m.shipped + m.disposed, 1), 2);
    elsif v_today > (v_last at time zone 'Europe/London')::date + 45 then
      v_action := 'damaged';
    else
      update public.amazon_order_items set state='sold', review_reason='Came back damaged. Waiting to see if Amazon pays you or sends it back', updated_at=now() where order_item_id=p_id;
      return null;
    end if;
  elsif v_back > 0 then
    update public.amazon_order_items set state='needs_review', review_reason=format('Refunded: %s of %s came back, %s fit to sell. Check by hand', v_back, i.quantity, v_good), updated_at=now() where order_item_id=p_id;
    return null;
  elsif v_today < i.refund_date + 45 then
    update public.amazon_order_items set state='sold', review_reason='Refunded. Waiting for it to come back. If it does not, you can claim from '||to_char(i.refund_date+45,'DD Mon YYYY'), updated_at=now() where order_item_id=p_id;
    return null;
  elsif v_today <= i.refund_date + 105 then
    update public.amazon_order_items set state='needs_review', review_reason='Refunded and never came back. Claim from Amazon by '||to_char(i.refund_date+105,'DD Mon YYYY'), updated_at=now() where order_item_id=p_id;
    return null;
  else
    update public.amazon_order_items set state='needs_review', review_reason='Refunded and never came back. The claim date passed on '||to_char(i.refund_date+105,'DD Mon YYYY')||'. Write it off as lost, unless you know where it is', updated_at=now() where order_item_id=p_id;
    return null;
  end if;

  select array_agg(purchase_id) into v_ids from public.amazon_order_units where order_item_id=p_id and released_at is null;
  begin
    perform public.amazon_return(p_id, v_action);
  exception when others then
    update public.amazon_order_items set state='needs_review', review_reason='Refunded, but could not be sorted automatically: '||sqlerrm, updated_at=now() where order_item_id=p_id;
    return null;
  end;
  if coalesce(v_fee,0) > 0 then
    update public.purchases set misc_fees=coalesce(misc_fees,0)+round(v_fee/i.quantity,2) where id=any(v_ids);
  end if;
  if m.removal_key is not null then update public.amazon_removals set used=used+i.quantity where removal_key=m.removal_key; end if;
  update public.amazon_order_items set auto_action=true where order_item_id=p_id;
  return v_action;
end $function$;

create or replace function public.amazon_settle() returns jsonb
language plpgsql set search_path to '' as $function$
declare r record; v_done int; v_ready boolean; v_pass int;
begin
  select returns_synced_at is not null into v_ready from public.amazon_sync_state where id=1;
  -- A second pass lets an item that has just gone back on sale match a later order.
  for v_pass in 1..3 loop
    for r in select i.order_item_id id from public.amazon_order_items i
         where i.return_action is null and i.reimbursed is null and (i.state in ('waiting','needs_review') or (i.state='sold' and (i.released_date is null or i.amazon_status='CANCELLED'
            or exists (select 1 from public.amazon_finance_events e where e.amazon_order_id=i.amazon_order_id and e.kind='refund')
            or exists (select 1 from public.amazon_order_units u join public.purchases p on p.id=u.purchase_id where u.order_item_id=i.order_item_id and u.released_at is null and p.status<>'sold'))))
         order by i.ordered_at, i.order_item_id loop
      perform public.amazon_process_item(r.id);
    end loop;
    v_done := 0;
    for r in select order_item_id id from public.amazon_order_items where refund_cost is not null and return_action is null and reimbursed is null order by refund_date, order_item_id loop
      perform public.amazon_apply_reimbursement(r.id);
      if v_ready and public.amazon_decide_refund(r.id) is not null then v_done := v_done + 1; end if;
    end loop;
    exit when v_done = 0;
  end loop;
  -- Real sales first; lost payments then use only what is left, including anything a sale just took back.
  for r in select e.event_key id from public.amazon_finance_events e
       where e.kind='reimbursement' and e.amazon_order_id='none' and e.applied_to is null and e.sorted_at is null order by e.first_shown_at, e.event_key loop
    perform public.amazon_apply_lost_stock(r.id);
  end loop;
  update public.amazon_order_items set review_reason = 'Customer refunded, return cost £'||to_char(refund_cost,'FM999990.00')||
      '. If it came back: back on sale, or damaged. If it never came back and Amazon has not paid: claim from '||to_char(refund_date+45,'DD Mon YYYY')||' to '||to_char(refund_date+105,'DD Mon YYYY')
   where state='needs_review' and review_reason like 'Customer refunded, return cost%';
  return (select coalesce(jsonb_object_agg(state,n),'{}') from (select state,count(*) n from public.amazon_order_items group by 1) q);
end $function$;

revoke all on function public.amazon_ingest_return(jsonb), public.amazon_ingest_removal(jsonb), public.amazon_decide_refund(text) from public, anon, authenticated;
grant execute on function public.amazon_ingest_return(jsonb), public.amazon_ingest_removal(jsonb), public.amazon_decide_refund(text) to service_role;
