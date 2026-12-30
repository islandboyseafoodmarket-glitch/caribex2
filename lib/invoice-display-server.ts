import type { SupabaseClient } from "@supabase/supabase-js";
import { invoiceShipmentTypeLabel } from "./invoice-consolidation";
import { sumSavedInvoiceAmounts } from "./invoice-saved-totals";
import { applyShipmentVisibility, isVisibleShipment } from "./shipment-visibility";
import { InvoiceGroupPaymentError, resolveInvoiceGroup, type InvoiceGroupMember } from "./invoice-group-payments-server";
import type { InvoiceDisplayItem, InvoiceDisplaySummary } from "./invoice-display";

const BATCH_SIZE = 100;
const PAGE_SIZE = 500;

export const INVOICE_DISPLAY_FIELDS = "id, tracking, tipo_paquete, nombre_paqueteria, contenido, numero_cliente_id, estado, billing_subtotal, billing_tax, billing_total, invoice_number, invoice_status, creado_en, invoice_sent_at, billing_calculation_version, handling_enabled";

type ShipmentRow = Record<string, any>;
type CheckinRow = Record<string, any>;

type DisplayGroup = {
  summary: InvoiceDisplaySummary;
  rows: ShipmentRow[];
  anchor: ShipmentRow;
  items: InvoiceDisplayItem[];
};

export class InvoiceDisplayError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
    this.name = "InvoiceDisplayError";
  }
}

function isFiniteValue(value: unknown): value is number | string {
  return value !== null && value !== undefined && Number.isFinite(Number(value));
}

export function requireSavedInvoiceAmounts(row: Record<string, any>) {
  const values = [row.billing_subtotal, row.billing_tax, row.billing_total];
  if (values.some((value) => !isFiniteValue(value))) {
    throw new InvoiceDisplayError(409, "INVOICE_BILLING_REVIEW_REQUIRED", "Saved invoice amounts are incomplete. An administrator must review this invoice before it can be displayed or sent.");
  }
  return { subtotal: Number(row.billing_subtotal), tax: Number(row.billing_tax), total: Number(row.billing_total) };
}

function requireSnapshotAmount(value: unknown): number {
  if (!isFiniteValue(value)) {
    throw new InvoiceDisplayError(409, "INVOICE_BILLING_REVIEW_REQUIRED", "The issued invoice snapshot is incomplete and requires administrator review.");
  }
  return Number(value);
}

function unavailableError(): InvoiceDisplayError {
  return new InvoiceDisplayError(503, "INVOICE_DISPLAY_UNAVAILABLE", "Invoice display data is temporarily unavailable. Please try again later.");
}

function mapGroupError(error: unknown): InvoiceDisplayError {
  if (error instanceof InvoiceDisplayError) return error;
  if (error instanceof InvoiceGroupPaymentError) {
    if (error.status === 409) return new InvoiceDisplayError(409, error.code, "Invoice grouping could not be verified. Reload the invoice and try again.");
    return unavailableError();
  }
  return unavailableError();
}

async function fetchShipmentRows(supabase: SupabaseClient, ids: string[]): Promise<ShipmentRow[]> {
  const rows: ShipmentRow[] = [];
  for (let offset = 0; offset < ids.length; offset += BATCH_SIZE) {
    const batch = ids.slice(offset, offset + BATCH_SIZE);
    const { data, error } = await applyShipmentVisibility(
      supabase.from("paquetes_registro").select(INVOICE_DISPLAY_FIELDS).in("id", batch),
    ).range(0, batch.length - 1);
    if (error) throw error;
    rows.push(...(data || []));
  }
  return rows;
}

async function fetchPagedContainerPackageIds(supabase: SupabaseClient, containerId: string): Promise<string[]> {
  const ids = new Set<string>();
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const { data, error } = await supabase.from("contenedor_paquetes")
      .select("paquete_id").eq("contenedor_id", containerId)
      .order("paquete_id", { ascending: true }).range(offset, offset + PAGE_SIZE - 1);
    if (error) throw error;
    for (const row of data || []) if (row.paquete_id) ids.add(String(row.paquete_id));
    if (!data || data.length < PAGE_SIZE) break;
  }
  return Array.from(ids);
}

async function fetchLatestChildCheckins(supabase: SupabaseClient, rootIds: string[]): Promise<Map<string, CheckinRow>> {
  const childIds = new Set<string>();
  for (let offset = 0; offset < rootIds.length; offset += BATCH_SIZE) {
    const roots = rootIds.slice(offset, offset + BATCH_SIZE);
    for (let page = 0; ; page += 1) {
      const { data, error } = await supabase.from("paquetes_checkin")
        .select("paquete_id")
        .in("parent_box_id", roots)
        .range(page * PAGE_SIZE, page * PAGE_SIZE + PAGE_SIZE - 1);
      if (error) throw error;
      for (const row of data || []) {
        const childId = String(row.paquete_id || "");
        if (childId) childIds.add(childId);
      }
      if (!data || data.length < PAGE_SIZE) break;
    }
  }

  const latest = new Map<string, CheckinRow>();
  const ids = Array.from(childIds);
  for (let offset = 0; offset < ids.length; offset += BATCH_SIZE) {
    const batch = ids.slice(offset, offset + BATCH_SIZE);
    for (let page = 0; ; page += 1) {
      const { data, error } = await supabase.from("paquetes_checkin")
        .select("paquete_id, parent_box_id, creado_en, id")
        .in("paquete_id", batch)
        .order("creado_en", { ascending: false }).order("id", { ascending: false })
        .range(page * PAGE_SIZE, page * PAGE_SIZE + PAGE_SIZE - 1);
      if (error) throw error;
      for (const row of data || []) {
        const childId = String(row.paquete_id || "");
        if (childId && !latest.has(childId)) latest.set(childId, row);
      }
      if (!data || data.length < PAGE_SIZE) break;
    }
  }
  return latest;
}

async function fetchLatestCheckins(supabase: SupabaseClient, ids: string[]): Promise<Map<string, CheckinRow>> {
  const latest = new Map<string, CheckinRow>();
  for (let offset = 0; offset < ids.length; offset += BATCH_SIZE) {
    const batch = ids.slice(offset, offset + BATCH_SIZE);
    for (let page = 0; ; page += 1) {
      const { data, error } = await supabase.from("paquetes_checkin")
        .select("paquete_id, parent_box_id, alto, ancho, largo, creado_en, id")
        .in("paquete_id", batch)
        .order("creado_en", { ascending: false }).order("id", { ascending: false })
        .range(page * PAGE_SIZE, page * PAGE_SIZE + PAGE_SIZE - 1);
      if (error) throw error;
      for (const row of data || []) {
        const packageId = String(row.paquete_id || "");
        if (packageId && !latest.has(packageId)) latest.set(packageId, row);
      }
      if (!data || data.length < PAGE_SIZE) break;
    }
  }
  return latest;
}

async function fetchLegacyInvoiceRows(supabase: SupabaseClient, customerId: string, invoiceNumber: string): Promise<ShipmentRow[]> {
  const rows: ShipmentRow[] = [];
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const { data, error } = await applyShipmentVisibility(
      supabase.from("paquetes_registro").select(INVOICE_DISPLAY_FIELDS)
        .eq("numero_cliente_id", customerId).eq("invoice_number", invoiceNumber),
    ).order("id", { ascending: true }).range(offset, offset + PAGE_SIZE - 1);
    if (error) throw error;
    rows.push(...(data || []));
    if (!data || data.length < PAGE_SIZE) break;
  }
  return rows;
}

async function fetchPaidByInvoice(supabase: SupabaseClient, ids: string[]): Promise<Map<string, number>> {
  const paidById = new Map<string, number>();
  for (let offset = 0; offset < ids.length; offset += BATCH_SIZE) {
    const batch = ids.slice(offset, offset + BATCH_SIZE);
    for (let page = 0; ; page += 1) {
      const { data, error } = await supabase.from("invoice_payment_balances")
        .select("invoice_id, paid").in("invoice_id", batch)
        .range(page * PAGE_SIZE, page * PAGE_SIZE + PAGE_SIZE - 1);
      if (error) throw error;
      for (const row of data || []) {
        if (!row.invoice_id) continue;
        const paid = Number(row.paid);
        if (!Number.isFinite(paid)) throw new InvoiceDisplayError(409, "INVOICE_PAYMENT_DATA_INVALID", "Invoice payment data could not be verified.");
        paidById.set(String(row.invoice_id), Math.max(0, paid));
      }
      if (!data || data.length < PAGE_SIZE) break;
    }
  }
  return paidById;
}

async function fetchPersistedGroupMembership(supabase: SupabaseClient, ids: string[]): Promise<Map<string, string>> {
  const groups = new Map<string, string>();
  for (let offset = 0; offset < ids.length; offset += BATCH_SIZE) {
    const batch = ids.slice(offset, offset + BATCH_SIZE);
    for (let page = 0; ; page += 1) {
      const { data, error } = await supabase.from("invoice_payment_group_members")
        .select("invoice_id, group_id").in("invoice_id", batch)
        .range(page * PAGE_SIZE, page * PAGE_SIZE + PAGE_SIZE - 1);
      if (error) throw error;
      for (const row of data || []) {
        if (row.invoice_id && row.group_id) groups.set(String(row.invoice_id), String(row.group_id));
      }
      if (!data || data.length < PAGE_SIZE) break;
    }
  }
  return groups;
}

function orderedIds(anchorId: string, ids: Iterable<string>): string[] {
  return [anchorId, ...Array.from(new Set(ids)).filter((id) => id !== anchorId).sort((left, right) => left.localeCompare(right))];
}

function hasSentMarker(row: ShipmentRow): boolean {
  const status = String(row.invoice_status || "").trim().toUpperCase();
  return Boolean(row.invoice_sent_at) || status === "SENT" || status === "PAID" || status === "PARTIALLY_PAID";
}

function isUnsentUnpaid(row: ShipmentRow, paid: number): boolean {
  const status = String(row.invoice_status || "").trim().toUpperCase();
  return !row.invoice_sent_at && status !== "SENT" && status !== "PAID" && status !== "PARTIALLY_PAID" && paid <= 0;
}

function buildItems(rows: ShipmentRow[], anchorId: string, latestCheckins: Map<string, CheckinRow>, snapshots?: Map<string, InvoiceGroupMember>): InvoiceDisplayItem[] {
  const items = rows.map((row) => {
    const checkin = latestCheckins.get(String(row.id));
    const snapshot = snapshots?.get(String(row.id));
    const dimensions = [checkin?.largo, checkin?.ancho, checkin?.alto].map(Number);
    const typeLabel = invoiceShipmentTypeLabel(row.tipo_paquete, checkin?.parent_box_id);
    const amounts = snapshot
      ? { subtotal: requireSnapshotAmount(snapshot.billing_subtotal), tax: requireSnapshotAmount(snapshot.billing_tax), total: requireSnapshotAmount(snapshot.billing_total) }
      : requireSavedInvoiceAmounts(row);
    return {
      id: String(row.id),
      tracking: String(row.tracking || ""),
      typeLabel,
      contents: row.contenido || null,
      dimensions: /\b(box|caja)\b/i.test(typeLabel) && dimensions.every((value) => Number.isFinite(value) && value > 0) ? dimensions.join(" × ") : null,
      isManualInvoice: /manual[\s_]+invoice/i.test(String(row.nombre_paqueteria || row.tipo_paquete || "")),
      ...amounts,
    };
  });
  return items.sort((left, right) => Number(right.id === anchorId) - Number(left.id === anchorId) || left.tracking.localeCompare(right.tracking) || left.id.localeCompare(right.id));
}

function validateIssuedMembers(issued: Awaited<ReturnType<typeof resolveInvoiceGroup>>, selectedId: string): { memberIds: string[]; snapshots: Map<string, InvoiceGroupMember> } {
  if (!issued || !Array.isArray(issued.members) || !issued.members.length) {
    throw new InvoiceDisplayError(409, "INVOICE_PAYMENT_GROUP_INVALID", "The issued invoice group could not be verified.");
  }
  const memberIds = issued.member_ids.map(String);
  const snapshots = new Map<string, InvoiceGroupMember>();
  for (const member of issued.members) {
    requireSnapshotAmount(member.billing_subtotal);
    requireSnapshotAmount(member.billing_tax);
    requireSnapshotAmount(member.billing_total);
    const id = String(member.invoice_id);
    if (snapshots.has(id)) throw new InvoiceDisplayError(409, "INVOICE_PAYMENT_GROUP_INVALID", "The issued invoice group could not be verified.");
    snapshots.set(id, member);
  }
  if (memberIds.length !== snapshots.size || memberIds.some((id) => !snapshots.has(id)) || !snapshots.has(selectedId)) {
    throw new InvoiceDisplayError(409, "INVOICE_PAYMENT_GROUP_INVALID", "The issued invoice group could not be verified.");
  }
  for (const value of [issued.subtotal, issued.tax, issued.total, issued.paid, issued.balance]) {
    if (!Number.isFinite(Number(value))) throw new InvoiceDisplayError(409, "INVOICE_PAYMENT_GROUP_INVALID", "The issued invoice group could not be verified.");
  }
  return { memberIds, snapshots };
}

/** Read-only. Previewing a group never creates membership, reprices, or records payments. */
export async function loadInvoiceDisplayGroup(supabase: SupabaseClient, invoiceId: string): Promise<DisplayGroup> {
  try {
    const { data: selected, error: selectedError } = await supabase.from("paquetes_registro")
      .select(INVOICE_DISPLAY_FIELDS).eq("id", invoiceId).maybeSingle();
    if (selectedError) throw selectedError;
    if (!selected || !isVisibleShipment(selected)) throw new InvoiceDisplayError(404, "INVOICE_NOT_FOUND", "Invoice not found");

    const { data: selectedCheckin, error: selectedCheckinError } = await supabase.from("paquetes_checkin")
      .select("parent_box_id").eq("paquete_id", invoiceId)
      .order("creado_en", { ascending: false }).order("id", { ascending: false }).limit(1).maybeSingle();
    if (selectedCheckinError) throw selectedCheckinError;
    if (selectedCheckin?.parent_box_id) {
      throw new InvoiceDisplayError(409, "INVOICE_CHILD_REQUIRES_PARENT", "Consolidated child packages must be opened from their parent box invoice.");
    }

    let issued: Awaited<ReturnType<typeof resolveInvoiceGroup>> = null;
    try {
      issued = await resolveInvoiceGroup(supabase, invoiceId);
    } catch (error) {
      throw mapGroupError(error);
    }

    const issuedMembers = issued ? validateIssuedMembers(issued, invoiceId) : null;
    const memberIds = issuedMembers?.memberIds || [invoiceId];
    const rows = await fetchShipmentRows(supabase, memberIds);
    const rowById = new Map(rows.map((row) => [String(row.id), row]));
    if (rows.length !== memberIds.length || rows.some((row) => !isVisibleShipment(row) || String(row.numero_cliente_id) !== String(selected.numero_cliente_id))) {
      throw new InvoiceDisplayError(409, "INVOICE_MEMBERSHIP_INVALID", "Invoice membership could not be verified.");
    }

    let discoveredIds = memberIds;
    let anchor: ShipmentRow = selected;
    if (!issued) {
      const { data: link, error: linkError } = await supabase.from("contenedor_paquetes")
        .select("contenedor_id").eq("paquete_id", invoiceId).limit(1).maybeSingle();
      if (linkError) throw linkError;
      const containerId = link?.contenedor_id ? String(link.contenedor_id) : null;
      const directIds = containerId ? await fetchPagedContainerPackageIds(supabase, containerId) : [];
      const directRows = directIds.length ? await fetchShipmentRows(supabase, directIds) : [];
      const directById = new Map(directRows.map((row) => [String(row.id), row]));
      if (!directById.has(invoiceId)) {
        directById.set(invoiceId, selected);
        directRows.push(selected);
      }

      const rootIds = directRows.filter((row) => String(row.numero_cliente_id) === String(selected.numero_cliente_id) && isVisibleShipment(row)).map((row) => String(row.id));
      const latestChildCheckins = rootIds.length ? await fetchLatestChildCheckins(supabase, rootIds) : new Map<string, CheckinRow>();
      const childIds = Array.from(latestChildCheckins.keys()).filter((id) => !directById.has(id));
      const childRows = childIds.length ? await fetchShipmentRows(supabase, childIds) : [];
      const activeChildren = childRows.filter((row) => {
        const latest = latestChildCheckins.get(String(row.id));
        return latest && rootIds.includes(String(latest.parent_box_id)) && String(row.numero_cliente_id) === String(selected.numero_cliente_id) && isVisibleShipment(row);
      });
      const operationalRows = [...directRows.filter((row) => String(row.numero_cliente_id) === String(selected.numero_cliente_id) && isVisibleShipment(row)), ...activeChildren];
      const operationalById = new Map(operationalRows.map((row) => [String(row.id), row]));
      operationalById.set(invoiceId, selected);

      const sentLegacy = Boolean(selected.invoice_number) && hasSentMarker(selected);
      if (sentLegacy) {
        const sharedRows = await fetchLegacyInvoiceRows(supabase, String(selected.numero_cliente_id), String(selected.invoice_number));
        for (const row of sharedRows) rowById.set(String(row.id), row);
        const sharedRootIds = new Set(sharedRows.map((row) => String(row.id)));
        for (const row of operationalRows) {
          const latest = latestChildCheckins.get(String(row.id));
          const parentIsSharedRoot = latest?.parent_box_id && sharedRootIds.has(String(latest.parent_box_id));
          if (String(row.invoice_number || "") === String(selected.invoice_number) || parentIsSharedRoot) rowById.set(String(row.id), row);
        }
        rowById.set(invoiceId, selected);
        const legacyIds = orderedIds(invoiceId, rowById.keys());
        const groupById = await fetchPersistedGroupMembership(supabase, legacyIds);
        discoveredIds = orderedIds(invoiceId, legacyIds.filter((id) => id === invoiceId || !groupById.has(id)));
      } else {
        const candidateIds = orderedIds(invoiceId, operationalById.keys());
        const paidById = await fetchPaidByInvoice(supabase, candidateIds);
        const groupById = await fetchPersistedGroupMembership(supabase, candidateIds);
        discoveredIds = orderedIds(invoiceId, candidateIds.filter((id) => id === invoiceId || (!groupById.has(id) && isUnsentUnpaid(operationalById.get(id)!, paidById.get(id) || 0))));
      }

      const discoveredRows = discoveredIds.map((id) => rowById.get(id) || operationalById.get(id)).filter((row): row is ShipmentRow => Boolean(row));
      if (discoveredRows.length !== discoveredIds.length) {
        throw new InvoiceDisplayError(409, "INVOICE_MEMBERSHIP_INVALID", "Invoice membership could not be verified.");
      }
      rows.splice(0, rows.length, ...discoveredRows);
      for (const row of discoveredRows) rowById.set(String(row.id), row);
      memberIds.splice(0, memberIds.length, ...discoveredIds);
      anchor = rowById.get(invoiceId) || selected;
    }

    const latestCheckins = await fetchLatestCheckins(supabase, memberIds);
    const snapshots = issuedMembers?.snapshots;
    if (issued) anchor = rowById.get(String(issued.invoice_id)) || selected;
    const items = buildItems(rows, String(anchor.id), latestCheckins, snapshots);

    let summary: InvoiceDisplaySummary;
    if (issued && issuedMembers) {
      const anchorRow = rowById.get(issued.invoice_id) || rows.find((row) => String(row.id) === String(issued.invoice_id)) || selected;
      summary = {
        invoice_id: invoiceId,
        anchor_id: String(issued.invoice_id),
        group_id: issued.group_id,
        member_ids: memberIds,
        invoice_number: anchorRow.invoice_number || selected.invoice_number || null,
        subtotal: Number(issued.subtotal),
        tax: Number(issued.tax),
        total: Number(issued.total),
        paid: Number(issued.paid),
        balance: Number(issued.balance),
        invoice_status: issued.invoice_status || anchorRow.invoice_status || "PENDING",
        billing_review_required: rows.some(row => row.billing_calculation_version !== "base-v2"),
      };
    } else {
      const totals = sumSavedInvoiceAmounts(rows.map(requireSavedInvoiceAmounts));
      const paidById = await fetchPaidByInvoice(supabase, memberIds);
      const paid = Number(memberIds.reduce((sum, id) => sum + (paidById.get(id) || 0), 0).toFixed(2));
      const balance = Number(Math.max(0, totals.total - paid).toFixed(2));
      summary = {
        invoice_id: invoiceId,
        anchor_id: String(anchor.id),
        group_id: null,
        member_ids: memberIds,
        invoice_number: anchor.invoice_number || selected.invoice_number || null,
        subtotal: totals.subtotal,
        tax: totals.tax,
        total: totals.total,
        paid,
        balance,
        invoice_status: balance <= 0 && totals.total > 0 ? "PAID" : (String(anchor.invoice_status || "").toUpperCase() === "PAID" ? "PENDING" : anchor.invoice_status || "PENDING"),
        billing_review_required: rows.some((row) => row.billing_calculation_version !== "base-v2"),
      };
    }

    return { summary, rows, anchor, items };
  } catch (error) {
    if (error instanceof InvoiceDisplayError) throw error;
    throw mapGroupError(error);
  }
}
