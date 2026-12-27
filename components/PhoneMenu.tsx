"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

const LINKS = [
  { href: "/dashboard", label: "Dashboard" },
  { href: "/dashboard/catalog", label: "Catalog" },
  { href: "/dashboard/inventory", label: "Inventory" },
  { href: "/dashboard/sales", label: "Sales" },
  { href: "/dashboard/amazon", label: "Amazon Orders" },
  { href: "/dashboard/expenses", label: "Expenses" },
  { href: "/dashboard/finance", label: "Finance" },
  { href: "/dashboard/shipments", label: "Shipments" },
  { href: "/dashboard/lego", label: "Lego" },
  { href: "/dashboard/reports", label: "Reports" },
  { href: "/dashboard/payout", label: "Payout" },
];

/** Phone-only menu. Hidden from the `md` breakpoint up, where the sidebar is used. */
export default function PhoneMenu({
  pathname,
  onSignOut,
  amazonWaiting = 0,
}: {
  pathname: string;
  onSignOut: () => void;
  amazonWaiting?: number;
}) {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open]);

  const isActive = (href: string) =>
    href === "/dashboard" ? pathname === href : pathname.startsWith(href);

  return (
    <div className="md:hidden">
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label="Open menu"
        aria-expanded={open}
        className="flex h-11 w-11 items-center justify-center rounded-xl border"
      >
        <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
          <path d="M3 5h14M3 10h14M3 15h14" />
        </svg>
      </button>

      {open ? (
        <div className="phone-menu fixed inset-0 z-[60] flex" role="dialog" aria-modal="true" aria-label="Menu">
          <nav className="flex h-full w-72 max-w-[82vw] flex-col overflow-y-auto border-r bg-white p-4">
            <div className="mb-4 flex items-center justify-between">
              <div className="text-lg font-bold text-neutral-900">KHL Tracker</div>
              <button type="button" onClick={() => setOpen(false)} className="h-11 rounded-xl border px-4 text-sm">
                Close
              </button>
            </div>

            <div className="space-y-1">
              {LINKS.map(({ href, label }) => (
                <Link
                  key={href}
                  href={href}
                  onClick={() => setOpen(false)}
                  aria-current={isActive(href) ? "page" : undefined}
                  className={[
                    "block rounded-xl px-3 py-3 text-base",
                    isActive(href) ? "bg-neutral-900 text-white" : "text-neutral-800 active:bg-neutral-100",
                  ].join(" ")}
                >
                  {label}
                  {href === "/dashboard/amazon" && amazonWaiting > 0 ? ` (${amazonWaiting})` : ""}
                </Link>
              ))}
            </div>

            <button type="button" onClick={onSignOut} className="mt-6 w-full rounded-xl border px-3 py-3 text-sm">
              Sign out
            </button>
          </nav>
          <button type="button" aria-label="Close menu" onClick={() => setOpen(false)} className="flex-1 bg-black/40" />
        </div>
      ) : null}
    </div>
  );
}
