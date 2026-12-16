"use client";

import { useEffect, useRef } from "react";

const MESSAGE = "Enter a quantity of 1 or more.";

/**
 * Whole-number quantity box that can be emptied while typing.
 * An empty box is held as 0, shows an error, and stops its form from saving.
 */
export default function QuantityInput({
  value,
  onChange,
  className,
}: {
  value: number;
  onChange: (next: number) => void;
  className?: string;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const invalid = !(value >= 1);

  useEffect(() => {
    ref.current?.setCustomValidity(invalid ? MESSAGE : "");
  }, [invalid]);

  return (
    <>
      <input
        ref={ref}
        className={className}
        type="text"
        inputMode="numeric"
        aria-label="Quantity"
        aria-invalid={invalid}
        value={value > 0 ? String(value) : ""}
        onChange={(e) => onChange(Number(e.target.value.replace(/\D/g, "").slice(0, 6)) || 0)}
      />
      {invalid ? <div className="mt-1 text-xs font-medium text-red-700">{MESSAGE}</div> : null}
    </>
  );
}
