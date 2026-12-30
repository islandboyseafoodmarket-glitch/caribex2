export type InvoiceDisplaySummary = {
  invoice_id: string;
  anchor_id: string;
  group_id: string | null;
  member_ids: string[];
  invoice_number: string | null;
  subtotal: number;
  tax: number;
  total: number;
  paid: number;
  balance: number;
  invoice_status: string;
  billing_review_required: boolean;
};

export type InvoiceDisplayItem = {
  id: string;
  tracking: string;
  typeLabel: string;
  contents?: string | null;
  dimensions?: string | null;
  isManualInvoice?: boolean;
  subtotal: number;
  tax: number;
  total: number;
};

export type InvoiceWithDisplaySummary = {
  subtotal?: number | null;
  tax?: number | null;
  total?: number | null;
  displaySummary?: InvoiceDisplaySummary | null;
};

/** Display only: never pass these aggregates back as the parent shipment's base. */
export function invoiceDisplayAmounts(invoice: InvoiceWithDisplaySummary) {
  return invoice.displaySummary || {
    subtotal: Number(invoice.subtotal || 0),
    tax: Number(invoice.tax || 0),
    total: Number(invoice.total || 0),
  };
}
