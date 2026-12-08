export function formatInvoiceNumber(accountNumber: number | string, invoiceDate: string | Date, sequence: number): string {
  const date = invoiceDate instanceof Date ? invoiceDate : new Date(invoiceDate);
  if (!Number.isFinite(date.getTime())) throw new Error("Invoice date is invalid");
  if (!Number.isInteger(sequence) || sequence < 300) throw new Error("Invoice sequence must start at 300");
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Tegucigalpa",
    month: "2-digit",
    day: "2-digit",
    year: "numeric",
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `#INV-${String(accountNumber)}-${values.month}${values.day}${values.year}-${sequence}`;
}
