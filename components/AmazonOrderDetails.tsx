"use client";

import { useEffect, useState } from "react";
import { supabase } from "../lib/supabase";

type OrderItem = {
  amazon_order_id: string;
  ordered_at: string | null;
  quantity: number;
  sold_date: string | null;
  released_date: string | null;
  amazon_fees_full: number | null;
  paid_back: number | null;
  fees_total: number | null;
  payout: number | null;
  refund_cost: number | null;
  refund_date: string | null;
  reimbursed: number | null;
  reimbursed_date: string | null;
};

const money = (n: number | null) => `£${Number(n ?? 0).toFixed(2)}`;
const day = (d: string | null) => (d ? d.slice(0, 10) : "-");

/** Amazon's own record for a sold item. Shows nothing if the sync didn't fill this sale in. */
export default function AmazonOrderDetails({ purchaseId }: { purchaseId: string | null | undefined }) {
  const [found, setFound] = useState<{ purchaseId: string; item: OrderItem } | null>(null);

  useEffect(() => {
    if (!purchaseId) return;
    let cancelled = false;

    (async () => {
      const { data: unit } = await supabase
        .from("amazon_order_units")
        .select("order_item_id")
        .eq("purchase_id", purchaseId)
        .is("released_at", null)
        .maybeSingle();
      if (cancelled || !unit) return;

      const { data } = await supabase
        .from("amazon_order_items")
        .select(
          "amazon_order_id, ordered_at, quantity, sold_date, released_date, amazon_fees_full, paid_back, fees_total, payout, refund_cost, refund_date, reimbursed, reimbursed_date"
        )
        .eq("order_item_id", unit.order_item_id)
        .maybeSingle();
      if (!cancelled && data) setFound({ purchaseId, item: data as OrderItem });
    })();

    return () => {
      cancelled = true;
    };
  }, [purchaseId]);

  if (!found || found.purchaseId !== purchaseId) return null;
  const item = found.item;

  return (
    <div className="rounded-2xl border p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="text-sm font-semibold text-neutral-900">Amazon Order</div>
        <span
          className={[
            "rounded-full border px-3 py-1 text-xs font-semibold",
            item.released_date
              ? "border-emerald-300 bg-emerald-50 text-emerald-800"
              : "border-amber-300 bg-amber-50 text-amber-800",
          ].join(" ")}
        >
          {item.released_date ? "Released" : "Deferred"}
        </span>
      </div>

      <div className="grid gap-y-2 text-sm text-neutral-800 sm:grid-cols-[180px_1fr]">
        <div className="font-semibold">Amazon order number:</div><div className="break-all">{item.amazon_order_id}</div>
        <div className="font-semibold">Customer ordered:</div><div>{day(item.ordered_at)}</div>
        <div className="font-semibold">Payment first showed:</div><div>{day(item.sold_date)}</div>
        <div className="font-semibold">Money released:</div><div>{item.released_date ? day(item.released_date) : "Not yet"}</div>
        <div className="font-semibold">Fees Amazon charged:</div><div>{money(item.amazon_fees_full)}</div>
        {Number(item.paid_back ?? 0) > 0 ? (
          <><div className="font-semibold">Postage buyer paid:</div><div>-{money(item.paid_back)}</div></>
        ) : null}
        <div className="font-semibold">Fees after postage:</div><div>{money(item.fees_total)}</div>
        <div className="font-semibold">Amazon payout:</div><div>{money(item.payout)}</div>
        {item.refund_cost != null ? (
          <><div className="font-semibold">Customer refunded:</div><div>{day(item.refund_date)}, cost you {money(item.refund_cost)}</div></>
        ) : null}
        {item.reimbursed != null ? (
          <><div className="font-semibold">Amazon paid you back:</div><div>{money(item.reimbursed)} on {day(item.reimbursed_date)}</div></>
        ) : null}
      </div>
      {item.quantity > 1 ? (
        <p className="mt-3 text-xs text-neutral-500">These figures are for the whole order of {item.quantity}.</p>
      ) : null}
    </div>
  );
}
