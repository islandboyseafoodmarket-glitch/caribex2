const normalizeAdminLabel = (value: unknown) => String(value ?? "")
  .trim()
  .normalize("NFD")
  .replace(/[\u0300-\u036f]/g, "")
  .toLowerCase()
  .replace(/[_-]+/g, " ")
  .replace(/\s+/g, " ");

export function adminPackageTypeLabel(value: unknown, fallback = "Shipment") {
  const raw = String(value ?? "").trim();
  if (!raw) return fallback;

  const normalized = normalizeAdminLabel(raw);
  const labels: Record<string, string> = {
    box: "Box",
    caja: "Box",
    package: "Package",
    paquete: "Package",
    shipment: "Shipment",
    envio: "Shipment",
    item: "Item",
  };
  return labels[normalized] || raw;
}

export function adminShipmentStatusLabel(value: unknown, fallback = "—") {
  const raw = String(value ?? "").trim();
  if (!raw) return fallback;

  const normalized = normalizeAdminLabel(raw);
  const exactLabels: Record<string, string> = {
    received: "Received",
    recibido: "Received",
    registered: "Checked in",
    registro: "Checked in",
    registrado: "Checked in",
    "check in": "Checked in",
    checkin: "Checked in",
    "checked in": "Checked in",
    transit: "In transit",
    "in transit": "In transit",
    transito: "In transit",
    "en transito": "In transit",
    unloaded: "Unloaded",
    descargado: "Unloaded",
    delivered: "Delivered",
    entregado: "Delivered",
    "picked up": "Picked up",
    recogido: "Picked up",
    consolidated: "Consolidated",
    consolidado: "Consolidated",
    pending: "Pending",
    pendiente: "Pending",
    "ready for pickup": "Ready for pickup",
    "listo para recoger": "Ready for pickup",
    "ready to be loaded": "Ready to be loaded",
    "listo para ser cargado": "Ready to be loaded",
    "en bodega listo para ser cargado": "Ready to be loaded",
  };
  if (exactLabels[normalized]) return exactLabels[normalized];

  if (normalized.includes("en transito") || normalized.includes("transito")) return "In transit";
  if (normalized.includes("descargado")) return "Unloaded";
  if (normalized.includes("entregado")) return "Delivered";
  if (normalized.includes("recogido")) return "Picked up";
  if (normalized.includes("registr")) return "Checked in";
  if (normalized.includes("recibido")) return "Received";
  return raw;
}

export function adminAccountTypeLabel(value: unknown, fallback = "—") {
  const raw = String(value ?? "").trim();
  if (!raw) return fallback;

  const normalized = normalizeAdminLabel(raw);
  const labels: Record<string, string> = {
    business: "Business",
    negocios: "Business",
    personal: "Personal",
    "personal account": "Personal",
    "developer / builder — prepaid": "Developer / Builder — Prepaid",
  };
  return labels[normalized] || raw;
}
