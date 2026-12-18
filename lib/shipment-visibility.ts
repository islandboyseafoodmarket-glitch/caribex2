type ShipmentVisibilityFields = {
  estado?: string | null;
  tipo_paquete?: string | null;
};

function isPurged(value: string | null | undefined): boolean {
  return String(value ?? "").trim().toUpperCase() === "PURGED";
}

/** Purged placeholders are retained in storage, not operational lists or totals. */
export function isVisibleShipment(shipment: ShipmentVisibilityFields): boolean {
  return !isPurged(shipment.estado) && !isPurged(shipment.tipo_paquete);
}

export function visibleShipments<T extends ShipmentVisibilityFields>(
  shipments: readonly T[] | null | undefined,
): T[] {
  return (shipments ?? []).filter(isVisibleShipment);
}

// Preserve legacy null statuses/types. A simple .neq() would also hide null rows.
// Use one logical group so search OR filters can be composed without overwriting.
export const SHIPMENT_VISIBILITY_FILTER =
  "and(or(estado.is.null,estado.neq.PURGED),or(tipo_paquete.is.null,tipo_paquete.neq.PURGED))";

export function applyShipmentVisibility<T extends { or(filters: string): unknown }>(
  query: T,
  searchOr?: string,
): T {
  const filter = searchOr
    ? `and(${SHIPMENT_VISIBILITY_FILTER},or(${searchOr}))`
    : SHIPMENT_VISIBILITY_FILTER;
  return query.or(filter) as T;
}
