import type { SupabaseClient } from "@supabase/supabase-js";
import { isVisibleShipment } from "./shipment-visibility";

export type ConsolidatedInvoicePackage = {
  id: string;
  tracking: string;
  typeLabel: string;
  subtotal?: number | null;
  tax?: number | null;
  total?: number | null;
};

export function invoiceShipmentTypeLabel(rawType: unknown, parentBoxId: unknown): string {
  const type = String(rawType || "Shipment").trim();
  return parentBoxId && type.toUpperCase() === "PACKAGE" ? "Consolidated package" : type;
}

/** Read-only: historical parent links must not expose a child that was later unlinked. */
export async function loadConsolidatedInvoicePackages(
  supabase: SupabaseClient,
  parentId: string,
): Promise<ConsolidatedInvoicePackage[]> {
  const childIds = new Set<string>();
  const pageSize = 500;
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await supabase.from("paquetes_checkin")
      .select("paquete_id")
      .eq("parent_box_id", parentId)
      .order("creado_en", { ascending: false })
      .range(offset, offset + pageSize - 1);
    if (error) throw error;
    for (const row of data || []) if (row.paquete_id) childIds.add(String(row.paquete_id));
    if (!data || data.length < pageSize) break;
  }
  const ids = Array.from(childIds);
  const packages: ConsolidatedInvoicePackage[] = [];
  for (let start = 0; start < ids.length; start += 100) {
    const latest = new Map<string, any>();
    for (let offset = 0; ; offset += pageSize) {
      const { data, error } = await supabase.from("paquetes_checkin")
        .select("paquete_id, parent_box_id, creado_en, paquetes_registro:paquete_id (id, tracking, tipo_paquete, estado, billing_subtotal, billing_tax, billing_total)")
        .in("paquete_id", ids.slice(start, start + 100))
        .order("creado_en", { ascending: false })
        .order("id", { ascending: false })
        .range(offset, offset + pageSize - 1);
      if (error) throw error;
      for (const row of data || []) if (!latest.has(String(row.paquete_id))) latest.set(String(row.paquete_id), row);
      if (!data || data.length < pageSize) break;
    }
    for (const row of Array.from(latest.values())) {
      const shipment = Array.isArray(row.paquetes_registro) ? row.paquetes_registro[0] : row.paquetes_registro;
      if (String(row.parent_box_id || "") !== parentId || !shipment || !isVisibleShipment(shipment)) continue;
      if (String(shipment.tipo_paquete || "").trim().toUpperCase() !== "PACKAGE") continue;
      packages.push({
        id: String(shipment.id),
        tracking: String(shipment.tracking || ""),
        typeLabel: "Consolidated package",
        subtotal: Number.isFinite(Number(shipment.billing_subtotal)) ? Number(shipment.billing_subtotal) : null,
        tax: Number.isFinite(Number(shipment.billing_tax)) ? Number(shipment.billing_tax) : null,
        total: Number.isFinite(Number(shipment.billing_total)) ? Number(shipment.billing_total) : null,
      });
    }
  }
  return packages.sort((left, right) => left.tracking.localeCompare(right.tracking));
}
