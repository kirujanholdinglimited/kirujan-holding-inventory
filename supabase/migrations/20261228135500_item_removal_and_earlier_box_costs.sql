-- earlier_box_cost: the item's share of a box it already went to Amazon in. Part of the item's own cost only;
-- the dashboard already counts the full cost of every box.
-- removal_fee: what Amazon charged to send the item back. A running expense on removal_fee_date.
alter table public.purchases add column if not exists earlier_box_cost numeric, add column if not exists removal_fee numeric, add column if not exists removal_fee_date date;
alter table public.amazon_removals add column if not exists completed_at timestamptz;

create or replace function public.amazon_unit_base_cost(p public.purchases) returns numeric
language sql stable set search_path to '' as $function$
  select case when coalesce(p.total_cost,0) > 0 then p.total_cost
              else coalesce(p.unit_cost,0) + coalesce(p.tax_amount,0) + coalesce(p.shipping_cost,0) end
       + coalesce(p.misc_fees,0) + coalesce(p.return_shipping_fee,0) + coalesce(p.fbm_shipping_fee,0) + coalesce(p.write_off_fee,0)
       + coalesce(p.earlier_box_cost,0) + coalesce(p.removal_fee,0)
       + coalesce((select case when coalesce(s.cost_per_item,0) > 0 then s.cost_per_item
                               when coalesce(s.units, s.total_units, 0) > 0 then coalesce(s.cost,0) / coalesce(s.units, s.total_units)
                               else 0 end
                   from public.shipments s where s.shipment_box_no = p.shipment_box_id limit 1), 0)
$function$;

create or replace function public.amazon_ingest_removal(j jsonb) returns text
language plpgsql set search_path to '' as $function$
begin
  insert into public.amazon_removals(removal_key,removal_id,order_type,order_status,sku,disposition,requested_at,completed_at,shipped,disposed,fee)
  values (concat_ws('|', j->>'order-id', j->>'sku', j->>'disposition'), j->>'order-id', j->>'order-type', j->>'order-status', j->>'sku', j->>'disposition', (j->>'request-date')::timestamptz,
          nullif(j->>'last-updated-date','')::timestamptz,
          coalesce(nullif(j->>'shipped-quantity','')::int,0), coalesce(nullif(j->>'disposed-quantity','')::int,0), coalesce(nullif(j->>'removal-fee','')::numeric,0))
  on conflict (removal_key) do update set order_status=excluded.order_status, completed_at=excluded.completed_at, shipped=excluded.shipped, disposed=excluded.disposed, fee=excluded.fee, updated_at=now();
  return 'ok';
end $function$;

do $do$
declare d text; o text;
begin
  d := replace(pg_get_functiondef('public.amazon_return(text,text,uuid)'::regprocedure), chr(13), '');
  o := $x$misc_fees=case when p_action='returned_to_me' then coalesce(misc_fees,0)+round(coalesce(v_box,0),2) else misc_fees end$x$;
  if position(o in d) > 0 then execute replace(d, o, $x$earlier_box_cost=case when p_action='returned_to_me' then coalesce(earlier_box_cost,0)+round(coalesce(v_box,0),2) else earlier_box_cost end$x$);
  elsif position('earlier_box_cost' in d) = 0 then raise exception 'amazon_return has changed'; end if;

  d := replace(pg_get_functiondef('public.amazon_decide_refund(text)'::regprocedure), chr(13), '');
  o := $x$set misc_fees=coalesce(misc_fees,0)+round(v_fee/i.quantity,2) where$x$;
  if position(o in d) > 0 then execute replace(d, o, $x$set removal_fee=coalesce(removal_fee,0)+round(v_fee/i.quantity,2),
      removal_fee_date=(coalesce(m.completed_at, m.requested_at) at time zone 'Europe/London')::date where$x$);
  elsif position('removal_fee' in d) = 0 then raise exception 'amazon_decide_refund has changed'; end if;

  d := replace(pg_get_functiondef('public.dashboard_monthly_performance(text)'::regprocedure), chr(13), '');
  if position('removal_by_period' in d) = 0 then
    o := E'  fbm_by_period as (\n';
    if position(o in d) = 0 or position('+ coalesce(sr.refund_loss, 0))::numeric, 2) as expenses' in d) = 0 or position('    left join fbm_by_period fb on fb.idx = pr.idx' in d) = 0 then raise exception 'dashboard_monthly_performance has changed'; end if;
    d := replace(d, o, $x$  removal_by_period as (
    select pr.idx, sum(coalesce(pp.removal_fee, 0))::numeric as removal_total
    from periods pr
    join priced_purchases pp
      on coalesce(pp.removal_fee, 0) > 0
     and pp.removal_fee_date between pr.p_start and pr.p_end
    group by pr.idx
  ),
$x$ || o);
    d := replace(d, '+ coalesce(sr.refund_loss, 0))::numeric, 2) as expenses', '+ coalesce(sr.refund_loss, 0) + coalesce(rm.removal_total, 0))::numeric, 2) as expenses');
    d := replace(d, '    left join fbm_by_period fb on fb.idx = pr.idx', E'    left join fbm_by_period fb on fb.idx = pr.idx\n    left join removal_by_period rm on rm.idx = pr.idx');
    execute d;
  end if;
end $do$;
