import {
  BILLABLE_INVOICE_ITEMS,
  CONSOLIDATION_UNIT_PRICE,
  type BillableInvoiceItem,
} from "./invoice-pricing";

/**
 * Return the invoice catalog with the current configured consolidation price.
 * A numeric zero is a valid configured fee; only missing, non-finite, or
 * negative values fall back to the legacy safe default.
 */
export function getConfiguredBillableInvoiceItems(
  consolidationFee: unknown,
  items: readonly BillableInvoiceItem[] = BILLABLE_INVOICE_ITEMS,
): BillableInvoiceItem[] {
  const fee = typeof consolidationFee === "number"
    && Number.isFinite(consolidationFee)
    && consolidationFee >= 0
    ? consolidationFee
    : CONSOLIDATION_UNIT_PRICE;

  return items.map((item) => item.id === "consolidation"
    ? { ...item, unitPrice: fee }
    : { ...item });
}

export function getConfiguredBillableInvoiceItem(
  itemId: string,
  consolidationFee: unknown,
  items: readonly BillableInvoiceItem[] = BILLABLE_INVOICE_ITEMS,
): BillableInvoiceItem | undefined {
  return getConfiguredBillableInvoiceItems(consolidationFee, items)
    .find((item) => item.id === itemId);
}
