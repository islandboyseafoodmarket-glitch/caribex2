const normalizeText = (value: unknown) => String(value || "")
  .trim()
  .normalize("NFD")
  .replace(/[\u0300-\u036f]/g, "")
  .toLowerCase()
  .replace(/[^a-z0-9]+/g, "_")
  .replace(/^_+|_+$/g, "");

/** Convert legacy/mobile labels to the canonical scanner workflow keys. */
export function normalizeWorkflowKey(value: unknown): string {
  const normalized = normalizeText(value);
  if (normalized === "received" || normalized === "recibido") return "RECEIVED";
  if (normalized === "check_in" || normalized === "checkin" || normalized === "registrado") return "CHECK_IN";
  if (normalized === "in_transit" || normalized === "transit" || normalized === "en_transito") return "IN_TRANSIT";
  if (normalized === "unloaded" || normalized.startsWith("descargado") || normalized === "ready" || normalized === "ready_for_pickup") return "UNLOADED";
  if (normalized === "picked_up" || normalized === "pickedup" || normalized === "entregado") return "PICKED_UP";
  return String(value || "").trim().toUpperCase();
}
