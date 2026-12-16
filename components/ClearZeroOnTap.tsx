"use client";

import { useEffect } from "react";

/**
 * On touchscreens, tapping a number box that only holds 0 selects the 0,
 * so the first digit typed replaces it (10, not 010). The value itself is
 * not changed until something is typed.
 */
export default function ClearZeroOnTap() {
  useEffect(() => {
    if (!window.matchMedia("(pointer: coarse)").matches) return;

    const onClick = (event: MouseEvent) => {
      const el = event.target;
      if (!(el instanceof HTMLInputElement) || el.readOnly || el.disabled) return;
      const isNumberBox = el.type === "number" || el.inputMode === "decimal" || el.inputMode === "numeric";
      if (isNumberBox && /^0+([.]0*)?$/.test(el.value)) el.select();
    };

    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, []);

  return null;
}
