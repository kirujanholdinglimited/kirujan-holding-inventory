"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { supabase } from "../../../lib/supabase";

type Item = {
  order_item_id: string;
  amazon_order_id: string;
  asin: string;
  title: string | null;
  quantity: number;
  ordered_at: string;
  state: string;
  review_reason: string | null;
  sale_total: number | null;
  payout: number | null;
  refund_cost: number | null;
  refund_date: string | null;
  return_action: string | null;
  auto_action: boolean;
};
type LostPayment = {
  event_key: string;
  asin: string;
  net_amount: number;
  first_shown_at: string;
  review_reason: string;
  sorted_at: string | null;
};
type Unit = { order_item_id: string; purchase_id: string | null };
type Purchase = { id: string; item_no: number };
type Product = { id: string; asin: string; brand: string; product_name: string; product_code: number };
type Action = "back_on_sale" | "returned_to_me" | "damaged" | "lost" | "sorted" | "undo_sorted" | "link" | "retry";

const ACTION_LABEL: Record<string, string> = {
  back_on_sale: "Back on sale",
  returned_to_me: "Returned to you",
  damaged: "Written off as damaged",
  lost: "Written off as lost",
  by_hand: "Sorted by you",
};

const money = (n: number | null) => (n == null ? "-" : `£${Number(n).toFixed(2)}`);
const day = (d: string | null) => (d ? d.slice(0, 10) : "-");
const btn = "min-h-11 rounded-xl border bg-white px-4 py-2 text-sm font-medium hover:bg-neutral-50 disabled:opacity-50";

export default function AmazonOrdersPage() {
  const [items, setItems] = useState<Item[]>([]);
  const [done, setDone] = useState<Item[]>([]);
  const [lost, setLost] = useState<LostPayment[]>([]);
  const [pending, setPending] = useState<Item[]>([]);
  const [itemNos, setItemNos] = useState<Record<string, string>>({});
  const [products, setProducts] = useState<Product[]>([]);
  const [search, setSearch] = useState("");
  const [linkChoice, setLinkChoice] = useState<Record<string, string>>({});
  const [lastRun, setLastRun] = useState<string | null>(null);
  const [notSetUp, setNotSetUp] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    const cols =
      "order_item_id, amazon_order_id, asin, title, quantity, ordered_at, state, review_reason, sale_total, payout, refund_cost, refund_date, return_action, auto_action";
    const [review, handled, state, catalogue, payments, refunded] = await Promise.all([
      supabase.from("amazon_order_items").select(cols).eq("state", "needs_review").order("ordered_at", { ascending: false }),
      supabase.from("amazon_order_items").select(cols).not("return_action", "is", null).order("updated_at", { ascending: false }).limit(20),
      supabase.from("amazon_sync_state").select("last_run_at").eq("id", 1).maybeSingle(),
      supabase.from("products").select("id, asin, brand, product_name, product_code").order("product_name").limit(1000),
      supabase
        .from("amazon_finance_events")
        .select("event_key, asin, net_amount, first_shown_at, review_reason, sorted_at")
        .eq("kind", "reimbursement")
        .is("applied_to", null)
        .not("review_reason", "is", null)
        .order("first_shown_at", { ascending: false }),
      supabase
        .from("amazon_order_items")
        .select(cols)
        .eq("state", "sold")
        .not("refund_cost", "is", null)
        .is("return_action", null)
        .is("reimbursed", null)
        .order("refund_date", { ascending: false }),
    ]);

    if (review.error) {
      // The sync tables only exist once the sync has been installed.
      if (review.error.code === "PGRST205" || review.error.code === "42P01") setNotSetUp(true);
      else setError(review.error.message);
      setLoading(false);
      return;
    }

    const all = [...((review.data ?? []) as Item[]), ...((handled.data ?? []) as Item[]), ...((refunded.data ?? []) as Item[])];
    const nos: Record<string, string> = {};
    if (all.length > 0) {
      const { data: units } = await supabase
        .from("amazon_order_units")
        .select("order_item_id, purchase_id")
        .in("order_item_id", all.map((i) => i.order_item_id));
      const ids = Array.from(new Set(((units ?? []) as Unit[]).map((u) => u.purchase_id).filter((v): v is string => Boolean(v))));
      if (ids.length > 0) {
        const { data: rows } = await supabase.from("purchases").select("id, item_no").in("id", ids);
        const byId = new Map(((rows ?? []) as Purchase[]).map((r) => [r.id, r.item_no]));
        for (const u of (units ?? []) as Unit[]) {
          const no = u.purchase_id ? byId.get(u.purchase_id) : undefined;
          if (no == null) continue;
          const parts = (nos[u.order_item_id] ?? "").split(", ").filter(Boolean);
          if (!parts.includes(String(no))) nos[u.order_item_id] = [...parts, String(no)].join(", ");
        }
      }
    }

    setItems((review.data ?? []) as Item[]);
    setDone((handled.data ?? []) as Item[]);
    setItemNos(nos);
    setPending((refunded.data ?? []) as Item[]);
    if (payments.error) setError(payments.error.message);
    setLost((payments.data ?? []) as LostPayment[]);
    setLastRun(state.data?.last_run_at ?? null);
    setProducts((catalogue.data ?? []) as Product[]);
    setLoading(false);
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- first load
    void load();
  }, [load]);

  async function act(item: Item | null, action: Action) {
    const name = item ? `${item.title?.slice(0, 60) ?? item.asin}` : "";
    const question: Partial<Record<Action, string>> = {
      back_on_sale: `Put this back on sale?\n\n${name}\n\nThe sale comes off your totals and the ${money(item?.refund_cost ?? null)} return cost is added.`,
      returned_to_me: `Did Amazon send this back to you?\n\n${name}\n\nThe sale comes off your totals, the ${money(item?.refund_cost ?? null)} return cost is added and the item moves to Processing, ready for a new box.`,
      damaged: `Write this off as damaged?\n\n${name}\n\nThe sale comes off your totals, the ${money(item?.refund_cost ?? null)} return cost is added and the item moves to damaged.`,
      lost: `Write this off as lost?\n\n${name}\n\nThe sale comes off your totals, the ${money(item?.refund_cost ?? null)} return cost is added and the item moves to damaged.`,
      sorted: `Mark this order as sorted?\n\n${name}\n\nThis only clears it from the list. It does not change your stock or sales.`,
    };
    if (question[action] && !window.confirm(question[action])) return;

    setBusy(item?.order_item_id ?? "all");
    setError(null);
    setNotice(null);
    const { error: rpcError } = await supabase.rpc("amazon_page_action", {
      p_order_item: item?.order_item_id ?? "",
      p_action: action,
      p_product: action === "link" && item ? linkChoice[item.order_item_id] || null : null,
    });
    if (rpcError) setError(rpcError.message);
    else
      setNotice(
        action === "retry"
          ? "Checked again."
          : action === "sorted"
            ? "Cleared from the list. Your stock and totals have not changed."
            : action === "undo_sorted"
              ? "Back on the list."
              : "Saved. Your dashboard totals now include this."
      );
    await load();
    setBusy(null);
  }

  async function actLost(payment: LostPayment, action: "lost_sorted" | "undo_lost_sorted") {
    if (action === "lost_sorted" && !window.confirm("Mark this payment as sorted?\n\nThis only clears it from the list. It does not change your stock or sales.")) return;
    setBusy(payment.event_key);
    setError(null);
    setNotice(null);
    const { error: rpcError } = await supabase.rpc("amazon_page_action", { p_order_item: payment.event_key, p_action: action, p_product: null });
    if (rpcError) setError(rpcError.message);
    else setNotice(action === "lost_sorted" ? "Cleared from the list. Your stock and totals have not changed." : "Back on the list.");
    await load();
    setBusy(null);
  }

  const waiting = items.length + lost.filter((p) => !p.sorted_at).length;

  const productByAsin = useMemo(() => new Map(products.map((p) => [p.asin.toUpperCase(), p])), [products]);

  // Every word typed must appear somewhere on the card.
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  const matches = (parts: (string | null | undefined)[], asin: string) => {
    if (words.length === 0) return true;
    const p = productByAsin.get(asin.toUpperCase());
    const text = [...parts, asin, p?.brand, p?.product_name].filter(Boolean).join(" ").toLowerCase();
    return words.every((w) => text.includes(w));
  };
  const itemMatches = (i: Item) =>
    matches(
      [
        i.title,
        i.amazon_order_id,
        itemNos[i.order_item_id],
        i.review_reason,
        i.refund_cost != null ? "refunded" : null,
        ACTION_LABEL[i.return_action ?? ""],
        i.auto_action ? "automatic" : null,
        money(i.sale_total),
        day(i.ordered_at),
      ],
      i.asin
    );
  const lostMatches = (p: LostPayment) => matches([p.review_reason, "lost item payment", money(p.net_amount), day(p.first_shown_at)], p.asin);

  const shown = items.filter(itemMatches);
  const refunds = shown.filter((i) => i.refund_cost != null);
  const others = shown.filter((i) => i.refund_cost == null);
  const pendingShown = pending.filter(itemMatches);
  const doneShown = done.filter(itemMatches);
  const lostShown = lost.filter(lostMatches);
  const lostWaiting = lostShown.filter((p) => !p.sorted_at);
  const lostSorted = lostShown.filter((p) => p.sorted_at);
  const found = shown.length + lostWaiting.length;

  if (notSetUp) {
    return (
      <div className="rounded-2xl border bg-white p-6">
        <h1 className="text-lg font-semibold">Amazon Orders</h1>
        <p className="mt-2 text-sm text-neutral-700">The Amazon sync isn&apos;t switched on yet.</p>
      </div>
    );
  }

  const ownName = (item: { asin: string }) => {
    const p = productByAsin.get(item.asin.toUpperCase());
    return p ? `${p.brand} ${p.product_name}` : null;
  };

  const card = (item: Item) => {
    const isRefund = item.refund_cost != null;
    const notInCatalogue = item.review_reason === "ASIN is not in your catalogue";
    const working = busy !== null;
    return (
      <li key={item.order_item_id} className="rounded-2xl border bg-white p-4">
        <div className="text-sm font-semibold text-neutral-900">{item.title ?? item.asin}</div>
        {ownName(item) ? <div className="mt-1 text-sm text-neutral-700"><b>In your tracker:</b> {ownName(item)}</div> : null}
        <div className="mt-2 grid gap-x-6 gap-y-1 text-sm text-neutral-700 sm:grid-cols-2 xl:grid-cols-3">
          <div><b>Order:</b> <span className="break-all">{item.amazon_order_id}</span></div>
          <div><b>Ordered:</b> {day(item.ordered_at)}</div>
          <div><b>Sold for:</b> {money(item.sale_total)}{item.quantity > 1 ? ` (${item.quantity} items)` : ""}</div>
          <div><b>ASIN:</b> {item.asin}</div>
          {itemNos[item.order_item_id] ? <div><b>Item ID:</b> {itemNos[item.order_item_id]}</div> : null}
          {isRefund ? <div><b>Refunded:</b> {day(item.refund_date)}, cost you {money(item.refund_cost)}</div> : null}
        </div>
        <p className="mt-3 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">{item.review_reason}</p>

        {notInCatalogue ? (
          <div className="mt-3 flex flex-wrap gap-2">
            <select
              aria-label="Product this order belongs to"
              className="min-h-11 min-w-0 max-w-full flex-1 rounded-xl border bg-white px-3 text-sm"
              value={linkChoice[item.order_item_id] ?? ""}
              onChange={(e) => setLinkChoice((prev) => ({ ...prev, [item.order_item_id]: e.target.value }))}
            >
              <option value="">Same as a product I already have...</option>
              {products.map((p) => (
                <option key={p.id} value={p.id}>{p.brand} {p.product_name} ({p.asin})</option>
              ))}
            </select>
            <button type="button" className={btn} disabled={working || !linkChoice[item.order_item_id]} onClick={() => act(item, "link")}>Link</button>
          </div>
        ) : null}

        <div className="mt-3 flex flex-wrap gap-2">
          {isRefund ? (
            <>
              <button type="button" className={btn} disabled={working} onClick={() => act(item, "back_on_sale")}>Back on sale</button>
              <button type="button" className={btn} disabled={working} onClick={() => act(item, "returned_to_me")}>Returned to me</button>
              <button type="button" className={btn} disabled={working} onClick={() => act(item, "damaged")}>Write off: damaged</button>
              <button type="button" className={btn} disabled={working} onClick={() => act(item, "lost")}>Write off: lost</button>
            </>
          ) : (
            <button type="button" className={btn} disabled={working} onClick={() => act(item, "sorted")}>I&apos;ve sorted this</button>
          )}
        </div>
      </li>
    );
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold text-neutral-900">Amazon Orders</h1>
          <p className="text-sm text-neutral-600">
            {loading ? "Loading..." : waiting === 0 ? "Nothing needs you right now." : `${waiting} ${waiting === 1 ? "thing needs" : "things need"} you.`}
            {lastRun ? ` Last checked Amazon: ${new Date(lastRun).toLocaleString("en-GB", { timeZone: "Europe/London", dateStyle: "medium", timeStyle: "short" })}.` : ""}
          </p>
        </div>
        <button type="button" className={btn} disabled={busy !== null || loading} onClick={() => act(null, "retry")}>
          {busy === "all" ? "Checking..." : "Try matching again"}
        </button>
      </div>

      <div className="flex gap-2">
        <input
          type="search"
          aria-label="Filter Amazon orders"
          placeholder="Filter by name, order number, ASIN or item ID"
          className="min-h-11 min-w-0 flex-1 rounded-xl border bg-white px-4 text-base"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        {search ? <button type="button" className={btn} onClick={() => setSearch("")}>Clear</button> : null}
      </div>
      {words.length > 0 && !loading ? (
        <p role="status" className="text-sm text-neutral-600">
          {found === 0 && pendingShown.length + doneShown.length + lostSorted.length === 0 ? "Nothing matches that." : `Showing ${found} of ${waiting}.`}
        </p>
      ) : null}

      {error ? <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</div> : null}
      {notice ? <div role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">{notice}</div> : null}

      {refunds.length > 0 ? (
        <section>
          <h2 className="mb-1 text-sm font-semibold text-neutral-900">Refunded: what happened to the item?</h2>
          <p className="mb-3 text-sm text-neutral-600">Until you choose, it still counts as sold.</p>
          <ul className="space-y-3">{refunds.map(card)}</ul>
        </section>
      ) : null}

      {others.length > 0 ? (
        <section>
          <h2 className="mb-3 text-sm font-semibold text-neutral-900">Not sure: please check</h2>
          <ul className="space-y-3">{others.map(card)}</ul>
        </section>
      ) : null}

      {lostWaiting.length > 0 ? (
        <section>
          <h2 className="mb-1 text-sm font-semibold text-neutral-900">Amazon payments for lost items</h2>
          <p className="mb-3 text-sm text-neutral-600">There was no spare item in Selling to match these to.</p>
          <ul className="space-y-3">
            {lostWaiting.map((payment) => (
              <li key={payment.event_key} className="rounded-2xl border bg-white p-4">
                <div className="text-sm font-semibold text-neutral-900">{ownName(payment) ?? payment.asin}</div>
                <div className="mt-2 text-sm text-neutral-700"><b>Date:</b> {day(payment.first_shown_at)}</div>
                <div className="text-sm text-neutral-700"><b>ASIN:</b> {payment.asin}</div>
                <p className="mt-3 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">{payment.review_reason}</p>
                <button type="button" className={`${btn} mt-3`} disabled={busy !== null} onClick={() => actLost(payment, "lost_sorted")}>I&apos;ve sorted this</button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {pendingShown.length > 0 ? (
        <section>
          <h2 className="mb-1 text-sm font-semibold text-neutral-900">Refunds waiting on Amazon</h2>
          <p className="mb-3 text-sm text-neutral-600">Nothing to do. These sort themselves out, but you can choose now if you already know.</p>
          <ul className="space-y-3">{pendingShown.map(card)}</ul>
        </section>
      ) : null}

      {doneShown.length > 0 || lostSorted.length > 0 ? (
        <section>
          <h2 className="mb-3 text-sm font-semibold text-neutral-900">Recently sorted</h2>
          <ul className="divide-y rounded-2xl border bg-white">
            {lostSorted.map((payment) => (
              <li key={payment.event_key} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm">
                <div className="min-w-0">
                  <div className="font-medium text-neutral-900">{ownName(payment) ?? payment.asin}</div>
                  <div className="text-neutral-600">Lost item payment {money(payment.net_amount)} · Sorted by you</div>
                </div>
                <button type="button" className={btn} disabled={busy !== null} onClick={() => actLost(payment, "undo_lost_sorted")}>Undo</button>
              </li>
            ))}
            {doneShown.map((item) => (
              <li key={item.order_item_id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm">
                <div className="min-w-0">
                  <div className="font-medium text-neutral-900">{item.title ?? item.asin}</div>
                  {ownName(item) ? <div className="text-neutral-700">In your tracker: {ownName(item)}</div> : null}
                  <div className="text-neutral-600">
                    {item.amazon_order_id} · {ACTION_LABEL[item.return_action ?? ""] ?? item.return_action}{item.auto_action ? " (automatic)" : ""}
                    {itemNos[item.order_item_id] ? ` · Item ${itemNos[item.order_item_id]}` : ""}
                  </div>
                </div>
                {item.return_action === "by_hand" && item.review_reason?.startsWith("Sorted by you:") ? (
                  <button type="button" className={btn} disabled={busy !== null} onClick={() => act(item, "undo_sorted")}>Undo</button>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
