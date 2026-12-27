-- Cost per item: use the discounted price, and count write-off/removal fees, the same as the site does.
create or replace function public.amazon_unit_base_cost(p public.purchases)
returns numeric language sql stable set search_path to '' as $$
  select case when coalesce(p.total_cost,0) > 0 then p.total_cost
              else coalesce(p.unit_cost,0) + coalesce(p.tax_amount,0) + coalesce(p.shipping_cost,0) end
       + coalesce(p.misc_fees,0) + coalesce(p.return_shipping_fee,0) + coalesce(p.fbm_shipping_fee,0) + coalesce(p.write_off_fee,0)
       + coalesce((select case when coalesce(s.cost_per_item,0) > 0 then s.cost_per_item
                               when coalesce(s.units, s.total_units, 0) > 0 then coalesce(s.cost,0) / coalesce(s.units, s.total_units)
                               else 0 end
                   from public.shipments s where s.shipment_box_no = p.shipment_box_id limit 1), 0)
$$;

-- Buttons on the Amazon orders page. Only the owner's login can use them.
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

  if p_action in ('back_on_sale','damaged','lost') then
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
    insert into public.amazon_asin_links(other_asin, product_id) values (i.asin, p_product);
    update public.amazon_finance_events set asin = asin where asin = i.asin;
    update public.amazon_order_items set asin = asin where asin = i.asin;
  else
    raise exception 'Unknown action';
  end if;

  perform public.amazon_settle();
  return 'ok';
end $$;
revoke all on function public.amazon_page_action(text, text, uuid) from public, anon;
grant execute on function public.amazon_page_action(text, text, uuid) to authenticated;
