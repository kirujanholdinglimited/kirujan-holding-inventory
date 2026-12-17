"use client";

import { useEffect } from "react";

/**
 * On touchscreens, entering a number box that only holds 0 selects the 0, so
 * the first digit typed replaces it (10, not 010). Covers both tapping the box
 * and reaching it with the keyboard's Next key. The value itself is not changed
 * until something is typed.
 */
export default function ClearZeroOnTap() {
  useEffect(() => {
    if (!window.matchMedia("(pointer: coarse)").matches) return;

    const selectZero = (target: EventTarget | null) => {
      if (!(target instanceof HTMLInputElement) || target.readOnly || target.disabled) return;
      const isNumberBox =
        target.type === "number" || target.inputMode === "decimal" || target.inputMode === "numeric";
      if (isNumberBox && /^0+([.]0*)?$/.test(target.value)) target.select();
    };

    const onClick = (event: MouseEvent) => selectZero(event.target);
    const onFocusIn = (event: FocusEvent) => {
      const target = event.target;
      // Wait for the browser to place its own cursor first.
      window.setTimeout(() => {
        if (document.activeElement === target) selectZero(target);
      }, 0);
    };

    document.addEventListener("click", onClick);
    document.addEventListener("focusin", onFocusIn);
    return () => {
      document.removeEventListener("click", onClick);
      document.removeEventListener("focusin", onFocusIn);
    };
  }, []);

  return null;
}
