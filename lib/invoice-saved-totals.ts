import { sumCurrencyAmounts } from "./invoice-handling";

export type SavedInvoiceAmounts = {
  subtotal?: number | null;
  tax?: number | null;
  total?: number | null;
};

function savedAmount(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * Display aggregation, not repricing. Sum raw decimal saved amounts and round
 * once, matching PostgreSQL numeric round. Two 0.375 fees remain 0.75, not 0.76.
 * Stored totals, including zero and credits, are authoritative. Missing totals
 * fall back to saved components without introducing binary-addition rounding.
 * Callers must supply each invoice member exactly once.
 */
export function sumSavedInvoiceAmounts(items: readonly SavedInvoiceAmounts[]) {
  const subtotals: number[] = [];
  const taxes: number[] = [];
  const totals: number[] = [];
  for (const item of items) {
    const subtotal = savedAmount(item.subtotal) ?? 0;
    const tax = savedAmount(item.tax) ?? 0;
    subtotals.push(subtotal);
    taxes.push(tax);
    const total = savedAmount(item.total);
    if (total !== null) totals.push(total);
    else totals.push(subtotal, tax);
  }
  return { subtotal: sumCurrencyAmounts(subtotals), tax: sumCurrencyAmounts(taxes), total: sumCurrencyAmounts(totals) };
}
