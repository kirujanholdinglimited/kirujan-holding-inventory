"use client";

import { useEffect } from "react";

const ERROR_BOX = ".bg-red-50.text-red-700.border-red-200.text-sm";

/**
 * Forms put their error message at the top, which is off-screen on a phone when
 * Save is at the bottom. On small screens this scrolls the message into view.
 */
export default function ShowFormErrors() {
  useEffect(() => {
    const isPhone = () => window.matchMedia("(max-width: 767.98px)").matches;
    const show = (box: Element | null | undefined) => {
      if (box && isPhone()) box.scrollIntoView({ block: "center", behavior: "smooth" });
    };

    const isFormError = (el: Element) => el.matches(`div${ERROR_BOX}`) && el.closest("form, .fixed.inset-0") !== null;

    // A message that has just appeared.
    const observer = new MutationObserver((changes) => {
      for (const change of changes) {
        for (const node of change.addedNodes) {
          if (node instanceof Element && isFormError(node)) return show(node);
        }
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });

    // The same message still being there after pressing Save again.
    const onSubmit = (event: Event) => {
      const form = event.target;
      if (!(form instanceof HTMLFormElement)) return;
      window.setTimeout(() => {
        if (form.isConnected) show(form.querySelector(`div${ERROR_BOX}`));
      }, 100);
    };
    document.addEventListener("submit", onSubmit, true);

    return () => {
      observer.disconnect();
      document.removeEventListener("submit", onSubmit, true);
    };
  }, []);

  return null;
}
