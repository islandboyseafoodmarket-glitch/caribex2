export type InvoiceEmailDecisionInput = {
  accountType?: string | null;
  invoiceReady: boolean;
  pendingShipments?: string[];
  invoiceStatus?: string | null;
  approvalStatus?: string | null;
  customerEmail?: string | null;
  total?: number | null;
};

export type InvoiceEmailDecision =
  | { send: true }
  | { send: false; reason: string };

/**
 * Account type does not change invoice-email eligibility. It is accepted in
 * the input so every public account type can be covered by the same contract.
 */
export function invoiceEmailDecision(input: InvoiceEmailDecisionInput): InvoiceEmailDecision {
  if (!input.invoiceReady) {
    const pending = (input.pendingShipments || []).filter(Boolean).join(", ");
    return {
      send: false,
      reason: `Invoice held until all items for this customer in the container are unloaded.${pending ? ` Pending: ${pending}` : ""}`,
    };
  }
  if (String(input.invoiceStatus || "").toUpperCase() === "SENT") {
    return { send: false, reason: "Invoice was already sent." };
  }
  if (String(input.approvalStatus || "").toUpperCase() !== "APPROVED") {
    return { send: false, reason: "Invoice requires review because the shipment has an internal note or photo." };
  }
  if (!String(input.customerEmail || "").trim()) {
    return { send: false, reason: "Customer has no email address." };
  }
  if (!Number.isFinite(Number(input.total)) || Number(input.total) <= 0) {
    return { send: false, reason: "Shipment has no valid billing total." };
  }
  return { send: true };
}
