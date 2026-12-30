import { roundMoney } from "./invoice-pricing";

export type SavedInvoiceAmounts = {
  subtotal?: number | null;
  tax?: number | null;
  total?: number | null;
};

function savedAmount(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * Display aggregation, not repricing. Never round historical member amounts
 * before summing: two saved 0.375 fees must remain 0.75, not become 0.76.
 * Stored totals are authoritative, including historical adjustments. Only a
 * missing total falls back to that member's saved subtotal plus saved fee.
 * Callers must supply each invoice member exactly once.
 */
export function sumSavedInvoiceAmounts(items: readonly SavedInvoiceAmounts[]) {
  const sums = items.reduce<{ subtotal: number; tax: number; total: number }>((sum, item) => {
    const subtotal = savedAmount(item.subtotal) ?? 0;
    const tax = savedAmount(item.tax) ?? 0;
    return {
      subtotal: sum.subtotal + subtotal,
      tax: sum.tax + tax,
      total: sum.total + (savedAmount(item.total) ?? subtotal + tax),
    };
  }, { subtotal: 0, tax: 0, total: 0 });

  return {
    subtotal: roundMoney(sums.subtotal),
    tax: roundMoney(sums.tax),
    total: roundMoney(sums.total),
  };
}
