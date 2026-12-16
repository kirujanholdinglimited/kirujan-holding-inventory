"use client";

import { useEffect } from "react";

const MAX_GAP_MS = 400;
const MAX_MOVE_PX = 30;

/**
 * Makes a double-tap on a touchscreen do what a double-click does with a mouse.
 *
 * Some phone browsers never send `dblclick`. After two quick taps in the same
 * spot this sends one, so the pages' existing onDoubleClick handlers run as is.
 * If the browser sends its own, this stays out of the way. Mouse clicks are ignored.
 */
export default function DoubleTap() {
  useEffect(() => {
    let last: { time: number; x: number; y: number } | null = null;
    let nativeAt = -Infinity;
    let timer: number | undefined;

    const onClick = (event: MouseEvent) => {
      if ((event as PointerEvent).pointerType !== "touch") return;

      const now = performance.now();
      const isSecondTap =
        last !== null &&
        now - last.time < MAX_GAP_MS &&
        Math.hypot(event.clientX - last.x, event.clientY - last.y) < MAX_MOVE_PX;

      if (!isSecondTap) {
        last = { time: now, x: event.clientX, y: event.clientY };
        return;
      }

      last = null;
      const target = event.target;
      const { clientX, clientY } = event;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (nativeAt >= now || !(target instanceof Element) || !target.isConnected) return;
        target.dispatchEvent(
          new MouseEvent("dblclick", { bubbles: true, cancelable: true, view: window, detail: 2, clientX, clientY })
        );
      }, 40);
    };

    const onNativeDoubleClick = (event: MouseEvent) => {
      if (event.isTrusted) nativeAt = performance.now();
    };

    document.addEventListener("click", onClick, true);
    document.addEventListener("dblclick", onNativeDoubleClick, true);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("click", onClick, true);
      document.removeEventListener("dblclick", onNativeDoubleClick, true);
    };
  }, []);

  return null;
}
