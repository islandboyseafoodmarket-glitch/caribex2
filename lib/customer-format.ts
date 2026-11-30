import { formatPortName } from "./port-format";

/** Format customer names for display without changing the stored database value. */
export function formatCustomerName(value: unknown, fallback = "Customer"): string {
  const raw = String(value ?? "").trim().replace(/\s+/g, " ");
  if (!raw) return fallback;
  return raw
    .split(" ")
    .map((word) => word
      .split(/([-'’])/)
      .map((part) => /^[-'’]$/.test(part) || !part ? part : `${part.charAt(0).toUpperCase()}${part.slice(1).toLowerCase()}`)
      .join("")
    )
    .join(" ");
}

/** Format stored port keys and names for customer-facing display. */
export { formatPortName };
