-- Product cost = cost of items sold or written off in the period, not everything bought in it.
-- April 6 also carries any gap between the filed closing stock and the item list, so the year opens on the filed figure.
do $mig$
declare
  d text := pg_get_functiondef('public.dashboard_monthly_performance(text)'::regprocedure);
  o text;
begin
  if position('cost_left_by_period' in d) > 0 then return; end if;
  o := d;
  d := replace(d, '  write_off_by_period as (', $c$  opening_gap as (
    select coalesce(
      (select fa.closing_stock from public.filed_accounts fa
        where fa.tax_year = (v_start_year - 1)::text || '-' || v_start_year::text)
      - (select coalesce(sum(pp.row_value), 0) from priced_purchases pp
          where coalesce(pp.quantity, 0) > 0
            and pp.purchase_effective_date <= make_date(v_start_year, 4, 5)
            and case pp.status
                  when 'sold' then pp.order_date > make_date(v_start_year, 4, 5)
                  when 'written_off' then pp.write_off_date > make_date(v_start_year, 4, 5)
                  when 'refunded' then coalesce(pp.returned_date, pp.refunded_date) > make_date(v_start_year, 4, 5)
                  else true
                end), 0)::numeric as gap
  ),
  cost_left_by_period as (
    select
      pr.idx,
      (coalesce(sum(pp.row_value), 0) + case when pr.idx = 0 then (select gap from opening_gap) else 0 end)::numeric as cost_left
    from periods pr
    left join priced_purchases pp
      on (pp.status = 'sold' and pp.sold_effective_date between pr.p_start and pr.p_end)
      or (pp.status = 'written_off' and pp.write_off_effective_date between pr.p_start and pr.p_end)
    group by pr.idx
  ),
  write_off_by_period as ($c$);
  if d = o then raise exception 'cost_left cte not added'; end if;
  o := d;
  d := replace(d, 'round((coalesce(pp2.product_cost_gross, 0) - coalesce(sr.original_cost, 0))::numeric, 2) as product_cost', 'round(coalesce(cl.cost_left, 0)::numeric, 2) as product_cost');
  if d = o then raise exception 'product_cost not replaced'; end if;
  o := d;
  d := replace(d, '    left join write_off_by_period wo on wo.idx = pr.idx', E'    left join cost_left_by_period cl on cl.idx = pr.idx\n    left join write_off_by_period wo on wo.idx = pr.idx');
  if d = o then raise exception 'join not added'; end if;
  execute d;
end
$mig$;
