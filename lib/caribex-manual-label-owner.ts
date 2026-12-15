import { formatAccountNumber, formatPortName } from "./port-format.ts";
import { normalizeFerryPort } from "./shipping-rules.ts";

export type CaribexManualLabelOwner = {
  account_number?: string | number | null;
  destination_port?: string | null;
};

export type CaribexManualLabelCustomer = {
  numero_cliente?: string | number | null;
  puerto?: string | null;
} | null;

function normalizeAccountNumber(value: unknown) {
  const accountNumber = String(value ?? "").trim();
  if (!accountNumber) return "";
  if (/^\d+$/.test(accountNumber)) return accountNumber.replace(/^0+(?=\d)/, "");
  return accountNumber.toLowerCase();
}

/** Generic labels (no account/port metadata) remain available to any customer. */
export function caribexManualLabelOwnerMatches(
  label: CaribexManualLabelOwner,
  customer: CaribexManualLabelCustomer,
) {
  const hasAccountOwner = label.account_number != null && String(label.account_number).trim() !== "";
  const hasPortOwner = label.destination_port != null && String(label.destination_port).trim() !== "";
  if (!hasAccountOwner && !hasPortOwner) return true;
  if (!customer) return false;

  if (hasAccountOwner && normalizeAccountNumber(label.account_number) !== normalizeAccountNumber(customer.numero_cliente)) {
    return false;
  }

  if (hasPortOwner) {
    const labelPort = normalizeFerryPort(label.destination_port);
    const customerPort = normalizeFerryPort(customer.puerto);
    if (!labelPort || labelPort !== customerPort) return false;
  }

  return true;
}

export function describeCaribexManualLabelOwner(label: CaribexManualLabelOwner) {
  const port = formatPortName(label.destination_port, "");
  const accountNumber = label.account_number == null || String(label.account_number).trim() === ""
    ? ""
    : formatAccountNumber(label.account_number, label.destination_port, "");
  const ownerParts = [port, accountNumber ? `account ${accountNumber}` : ""].filter(Boolean);
  return ownerParts.join(" ") || "its assigned customer";
}

export function caribexManualLabelOwnerMismatchMessage(label: CaribexManualLabelOwner) {
  return `This Caribex label is assigned to ${describeCaribexManualLabelOwner(label)}. Select that customer before receiving the shipment.`;
}
