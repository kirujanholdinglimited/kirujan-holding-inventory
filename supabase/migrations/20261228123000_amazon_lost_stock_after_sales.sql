-- Real sales always come before "Amazon paid for a lost item". Lost payments only use what is left over,
-- give an item back if a sale turns up for it later, and go on the Amazon Orders page when nothing fits.
alter table public.amazon_finance_events add column if not exists review_reason text, add column if not exists sorted_at timestamptz;

create or replace function public.amazon_apply_lost_stock(p_event text) returns text
language plpgsql set search_path to 'pg_catalog','public' as $function$
declare e public.amazon_finance_events; v_day date; v_ids uuid[]; v_pence bigint; k int; s numeric; b numeric;
begin
  perform pg_advisory_xact_lock(981003);
  select * into e from public.amazon_finance_events where event_key=p_event for update;
  if not found or e.kind<>'reimbursement' or e.amazon_order_id<>'none' or e.applied_to is not null or e.sorted_at is not null or e.net_amount=0 then return 'skipped'; end if;
  if e.first_shown_at < (select start_from from public.amazon_sync_state where id=1) then return 'before start date'; end if;
  if e.net_amount < 0 or e.quantity < 1 then
    update public.amazon_finance_events set review_reason=format('Amazon took back £%s it had paid you for a lost item: check by hand', to_char(-e.net_amount,'FM999990.00')) where event_key=p_event;
    return 'taken back';
  end if;
  v_day := (e.first_shown_at at time zone 'Europe/London')::date;
  select array_agg(id order by purchase_date, item_no) into v_ids from (
    select p.id, p.purchase_date, p.item_no from public.purchases p join public.products r on r.id=p.product_id
     where upper(r.asin)=upper(e.asin) and p.status='selling' and p.quantity=1 and p.purchase_date<=v_day and (p.last_return_date is null or p.last_return_date<=v_day)
       and not exists (select 1 from public.shipments s where s.shipment_box_no=p.shipment_box_id and s.shipment_date > v_day)
     order by p.purchase_date, p.item_no limit e.quantity for update of p) q;
  if coalesce(array_length(v_ids,1),0) < e.quantity then
    update public.amazon_finance_events set review_reason=format('Amazon paid you £%s for %s lost, but found %s spare in Selling', to_char(e.net_amount,'FM999990.00'), e.quantity, coalesce(array_length(v_ids,1),0)) where event_key=p_event;
    return 'no stock to match';
  end if;
  v_pence := round(e.net_amount*100);
  for k in 1..e.quantity loop
    s := ((v_pence/e.quantity) + (case when k <= v_pence % e.quantity then 1 else 0 end))::numeric/100;
    select public.amazon_unit_base_cost(p) into b from public.purchases p where p.id=v_ids[k];
    update public.purchases set status='sold', sale_type='FBA', order_no=public.get_next_order_no(), order_date=v_day, sold_amount=s, amazon_fees=0, amazon_payout=s,
      profit_loss=s-b, roi=case when b>0 then (s-b)/b*100 else 0 end where id=v_ids[k];
  end loop;
  update public.amazon_finance_events set applied_to=v_ids, review_reason=null where event_key=p_event;
  return 'paid by Amazon';
end $function$;

-- Frees items held by a lost payment so a real sale can use them. Returns how many were freed.
create or replace function public.amazon_free_lost_stock(p_product uuid, p_day date, p_need int) returns int
language plpgsql set search_path to 'pg_catalog','public' as $function$
declare e record; v_freed int := 0; n int;
begin
  for e in select f.event_key, f.applied_to from public.amazon_finance_events f
            where f.kind='reimbursement' and f.amazon_order_id='none' and f.applied_to is not null
              and exists (select 1 from public.purchases p where p.id=any(f.applied_to) and p.product_id=p_product and p.purchase_date<=p_day)
              and not exists (select 1 from public.purchases p where p.id=any(f.applied_to) and (p.status<>'sold' or coalesce(p.amazon_fees,0)<>0))
            order by f.first_shown_at desc loop
    exit when v_freed >= p_need;
    update public.purchases set status='selling', order_no=null, sold_amount=null, amazon_fees=null, amazon_payout=null,
           profit_loss=null, roi=null, order_date=null, sale_type=null where id=any(e.applied_to);
    get diagnostics n = row_count;
    v_freed := v_freed + n;
    update public.amazon_finance_events set applied_to=null where event_key=e.event_key;
  end loop;
  return v_freed;
end $function$;
revoke all on function public.amazon_free_lost_stock(uuid,date,int) from public, anon, authenticated;
grant execute on function public.amazon_free_lost_stock(uuid,date,int) to service_role;

do $do$
declare d text; o text; n text;
begin
  d := replace(pg_get_functiondef('public.amazon_process_item(text)'::regprocedure), chr(13), '');
  o := $x$    if coalesce(array_length(v_ids,1),0) < i.quantity then
      return public.amazon_review($x$;
  n := $x$    if coalesce(array_length(v_ids,1),0) < i.quantity
       and public.amazon_free_lost_stock(v_product, v_day, i.quantity - coalesce(array_length(v_ids,1),0)) > 0 then
      select array_agg(id order by purchase_date, item_no) into v_ids from (
        select id, purchase_date, item_no from public.purchases
         where product_id=v_product and status='selling' and quantity=1 and purchase_date<=v_day and (last_return_date is null or last_return_date<=v_day)
         order by purchase_date, item_no limit i.quantity for update) q;
    end if;
$x$ || o;
  if position('amazon_free_lost_stock' in d) = 0 then
    if position(o in d) = 0 then raise exception 'amazon_process_item has changed'; end if;
    execute replace(d, o, n);
  end if;

  d := replace(pg_get_functiondef('public.amazon_page_action(text,text,uuid)'::regprocedure), chr(13), '');
  o := $x$  select * into i from public.amazon_order_items where order_item_id = p_order_item for update;$x$;
  n := $x$  if p_action in ('lost_sorted','undo_lost_sorted') then
    update public.amazon_finance_events set sorted_at = case when p_action = 'lost_sorted' then now() end
     where event_key = p_order_item and kind = 'reimbursement' and amazon_order_id = 'none' and applied_to is null
       and review_reason is not null and (sorted_at is null) = (p_action = 'lost_sorted');
    get diagnostics n = row_count;
    if n = 0 then raise exception 'This payment is not waiting for you'; end if;
    perform public.amazon_settle();
    return 'ok';
  end if;
$x$ || o;
  if position('lost_sorted' in d) = 0 then
    if position(o in d) = 0 then raise exception 'amazon_page_action has changed'; end if;
    execute replace(d, o, n);
  end if;
end $do$;

create or replace function public.amazon_settle() returns jsonb
language plpgsql set search_path to '' as $function$
declare r record;
begin
  for r in select i.order_item_id id from public.amazon_order_items i
       where i.return_action is null and i.reimbursed is null and (i.state in ('waiting','needs_review') or (i.state='sold' and (i.released_date is null or i.amazon_status='CANCELLED'
          or exists (select 1 from public.amazon_finance_events e where e.amazon_order_id=i.amazon_order_id and e.kind='refund')
          or exists (select 1 from public.amazon_order_units u join public.purchases p on p.id=u.purchase_id where u.order_item_id=i.order_item_id and u.released_at is null and p.status<>'sold'))))
       order by i.ordered_at, i.order_item_id loop
    perform public.amazon_process_item(r.id);
  end loop;
  -- Real sales first; lost payments then use only what is left, including anything a sale just took back.
  for r in select e.event_key id from public.amazon_finance_events e
       where e.kind='reimbursement' and e.amazon_order_id='none' and e.applied_to is null and e.sorted_at is null order by e.first_shown_at, e.event_key loop
    perform public.amazon_apply_lost_stock(r.id);
  end loop;
  for r in select order_item_id from public.amazon_order_items where refund_cost is not null and return_action is null and reimbursed is null
     loop perform public.amazon_apply_reimbursement(r.order_item_id); end loop;
  update public.amazon_order_items set review_reason = 'Customer refunded, return cost £'||to_char(refund_cost,'FM999990.00')||
      '. If it came back: back on sale, or damaged. If it never came back and Amazon has not paid: claim from '||to_char(refund_date+45,'DD Mon YYYY')||' to '||to_char(refund_date+105,'DD Mon YYYY')
   where state='needs_review' and review_reason like 'Customer refunded, return cost%';
  return (select coalesce(jsonb_object_agg(state,n),'{}') from (select state,count(*) n from public.amazon_order_items group by 1) q);
end $function$;
