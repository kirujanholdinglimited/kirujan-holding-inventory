-- New choice for refunded orders: Amazon sent the item back to the owner.
-- It goes to Processing with no box. The first trip's box cost moves to misc so it isn't lost.
alter table public.amazon_order_items drop constraint amazon_order_items_return_action_check;
alter table public.amazon_order_items add constraint amazon_order_items_return_action_check
  check (return_action = any (array['back_on_sale','damaged','lost','returned_to_me','by_hand']));

create or replace function public.amazon_return(p_order_item text, p_action text, p_purchase uuid default null)
returns integer language plpgsql set search_path to 'pg_catalog', 'public' as $$
declare i public.amazon_order_items; v_total int; v_pence bigint; v_done int := 0; u record; c numeric; v_box numeric;
begin
  perform pg_advisory_xact_lock(981003);
  if p_action not in ('back_on_sale','damaged','lost','returned_to_me') then raise exception 'Choose back on sale, returned to me, damaged or lost'; end if;
  select * into i from public.amazon_order_items where order_item_id=p_order_item for update;
  if not found or i.refund_cost is null then raise exception 'No refund to deal with on this order'; end if;
  if i.return_action is not null then raise exception 'This return is already done'; end if;
  v_total := i.quantity; v_pence := round(i.refund_cost*100);
  for u in select x.id, x.purchase_id, row_number() over (order by x.id) k from public.amazon_order_units x
            where x.order_item_id=p_order_item and x.released_at is null and (p_purchase is null or x.purchase_id=p_purchase) order by x.id loop
    c := ((v_pence / v_total) + (case when u.k <= v_pence % v_total then 1 else 0 end))::numeric/100;
    select coalesce(case when coalesce(s.cost_per_item,0) > 0 then s.cost_per_item
                         when coalesce(s.units, s.total_units, 0) > 0 then coalesce(s.cost,0) / coalesce(s.units, s.total_units) end, 0)
      into v_box from public.purchases p join public.shipments s on s.shipment_box_no=p.shipment_box_id where p.id=u.purchase_id limit 1;
    update public.purchases set return_shipping_fee=coalesce(return_shipping_fee,0)+c, last_return_date=i.refund_date,
      sold_amount=null, amazon_fees=null, amazon_payout=null, profit_loss=null, roi=null,
      status=case p_action when 'back_on_sale' then 'selling' when 'returned_to_me' then 'processing' else 'written_off' end,
      misc_fees=case when p_action='returned_to_me' then coalesce(misc_fees,0)+round(coalesce(v_box,0),2) else misc_fees end,
      shipment_box_id=case when p_action='returned_to_me' then null else shipment_box_id end,
      write_off_reason=case p_action when 'damaged' then 'Unsellable Condition' when 'lost' then 'Lost Item' else write_off_reason end,
      write_off_date=case when p_action in ('damaged','lost') then i.refund_date else write_off_date end,
      tax_year=case when p_action in ('damaged','lost') then public.uk_tax_year(i.refund_date) else tax_year end
     where id=u.purchase_id and status='sold';
    if not found then raise exception 'That item is not marked as sold any more'; end if;
    update public.amazon_order_units set released_at=now() where id=u.id;
    v_done := v_done+1;
  end loop;
  if v_done = 0 then raise exception 'No sold item is matched to this order'; end if;
  if not exists (select 1 from public.amazon_order_units where order_item_id=p_order_item and released_at is null) then
    update public.amazon_order_items set return_action=p_action, state='sold', review_reason=null, updated_at=now() where order_item_id=p_order_item;
  end if;
  return v_done;
end $$;

create or replace function public.amazon_page_action(p_order_item text, p_action text, p_product uuid default null)
returns text language plpgsql security definer set search_path to '' as $$
declare i public.amazon_order_items; n int;
begin
  if not (select private.is_owner()) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if p_action = 'retry' then
    perform public.amazon_settle();
    return 'ok';
  end if;
  select * into i from public.amazon_order_items where order_item_id = p_order_item for update;
  if not found then raise exception 'Order not found'; end if;
  if p_action in ('back_on_sale','returned_to_me','damaged','lost') then
    perform public.amazon_return(p_order_item, p_action);
  elsif p_action = 'sorted' then
    if i.state <> 'needs_review' then raise exception 'This order is not waiting for you'; end if;
    if i.refund_cost is not null then raise exception 'Choose what happened to the returned item instead'; end if;
    update public.amazon_order_items set return_action = 'by_hand', state = 'sold', review_reason = 'Sorted by you: ' || coalesce(i.review_reason,''), updated_at = now()
     where order_item_id = p_order_item;
  elsif p_action = 'undo_sorted' then
    update public.amazon_order_items set return_action = null, state = 'waiting', review_reason = null, updated_at = now()
     where order_item_id = p_order_item and return_action = 'by_hand' and review_reason like 'Sorted by you:%';
    get diagnostics n = row_count;
    if n = 0 then raise exception 'Nothing to undo on this order'; end if;
  elsif p_action = 'link' then
    if i.state <> 'needs_review' or p_product is null or not exists (select 1 from public.products where id = p_product) then raise exception 'Choose a product from your catalogue'; end if;
    if exists (select 1 from public.products where upper(asin) = upper(i.asin)) then raise exception 'This code is already in your catalogue'; end if;
    insert into public.amazon_asin_links(other_asin, product_id) values (upper(i.asin), p_product);
    update public.amazon_finance_events set asin = asin where asin = i.asin;
    update public.amazon_order_items set asin = asin where asin = i.asin;
  else
    raise exception 'Unknown action';
  end if;
  perform public.amazon_settle();
  return 'ok';
end $$;
