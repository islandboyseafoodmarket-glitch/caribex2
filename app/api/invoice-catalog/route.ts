import { NextResponse } from "next/server";
import { BILLABLE_INVOICE_ITEMS, INVOICE_DISCOUNTS, formatCatalogCharge, formatInvoiceDiscountLine, parseInvoiceChargeLine, parseInvoiceDiscountLine, roundMoney, type InvoiceDiscountCode } from "@/lib/invoice-pricing";
import { getInvoicePricingSettings } from "@/lib/invoice-settings-server";
import { formatConsolidationFeeCharge } from "@/lib/workflow-billing";
import { FERRY_PORT, normalizeFerryPort } from "@/lib/shipping-rules";
import {
  adminClient,
  applyInvoiceBillingChange,
  billingErrorResponse,
  InvoiceBillingError,
  normalizeBillingResult,
  optionalExpectedTotal,
  requireInvoiceActor,
  type InvoiceActor,
} from "@/lib/invoice-billing-server";
import type { SupabaseClient } from "@supabase/supabase-js";

async function invoiceContext(supabase: SupabaseClient, shipmentId: string) {
  const { data: shipment, error: shipmentError } = await supabase
    .from("paquetes_registro")
    .select("id, tracking, tipo_paquete, numero_cliente_id, billing_subtotal, billing_tax, billing_total, invoice_status, numero_cliente:numero_cliente_id (puerto)")
    .eq("id", shipmentId)
    .maybeSingle();
  if (shipmentError) throw shipmentError;
  if (!shipment) throw new InvoiceBillingError(404, "INVOICE_NOT_FOUND", "Invoice shipment not found");

  const { data: checkin, error: checkinError } = await supabase
    .from("paquetes_checkin")
    .select("id, cargos_adicionales, parent_box_id")
    .eq("paquete_id", shipment.id)
    .order("creado_en", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (checkinError) throw checkinError;
  return { shipment, checkin };
}

function chargeLines(value: unknown): string[] {
  return String(value || "").split(",").map((line) => line.trim()).filter(Boolean);
}

function chargeText(lines: string[]): string | null {
  return lines.join(", ") || null;
}

function expectedTotal(body: Record<string, unknown>) {
  return optionalExpectedTotal(body.expected_total);
}

function resultResponse(row: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  const result = normalizeBillingResult(row);
  return NextResponse.json({
    ok: true,
    ...extra,
    subtotal: result.subtotal,
    tax: result.tax,
    total: result.total,
    taxEnabled: result.taxEnabled,
    invoice: result.row,
  });
}

async function addCatalogItem(
  supabase: SupabaseClient,
  staff: InvoiceActor,
  body: Record<string, unknown>,
) {
  const shipmentId = String(body.shipment_id || "").trim();
  const itemId = String(body.item_id || "").trim();
  const quantity = Number(body.quantity);
  const catalogItem = BILLABLE_INVOICE_ITEMS.find((candidate) => candidate.id === itemId);
  if (!shipmentId || !catalogItem) return NextResponse.json({ error: "A shipment and valid catalog item are required" }, { status: 400 });
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 100) {
    return NextResponse.json({ error: "Quantity must be a whole number from 1 to 100" }, { status: 400 });
  }

  const pricing = await getInvoicePricingSettings(supabase);
  const item = catalogItem.id === "consolidation" ? { ...catalogItem, unitPrice: pricing.consolidationFee } : catalogItem;
  const { shipment, checkin } = await invoiceContext(supabase, shipmentId);
  if (item.id === "consolidation" && checkin?.parent_box_id && String(shipment.tipo_paquete || "").trim().toUpperCase() === "PACKAGE") {
    return NextResponse.json({ error: "This consolidated package's fee is already included. Additional consolidations must be added to the parent BOX invoice." }, { status: 409 });
  }

  const addedAmount = roundMoney(item.unitPrice * quantity);
  const priorCharges = chargeLines(checkin?.cargos_adicionales);
  const chargeLabel = item.id === "consolidation"
    ? formatConsolidationFeeCharge(addedAmount)
    : formatCatalogCharge(item, quantity);
  const nextCharges = [...priorCharges, chargeLabel];
  const row = await applyInvoiceBillingChange(supabase, {
    invoiceId: shipment.id,
    actorId: staff.user.id,
    operation: "add_extra",
    extrasDelta: addedAmount,
    checkinId: checkin?.id || null,
    charges: chargeText(nextCharges),
    expectedTotal: expectedTotal(body) ?? shipment.billing_total,
  });
  return resultResponse(row, { chargeLabel });
}

function discountEntries(lines: string[]) {
  return lines.map((label, index) => ({
    index,
    label,
    parsed: parseInvoiceChargeLine(label),
    discount: parseInvoiceDiscountLine(label),
  })).filter((entry) => entry.discount || (entry.parsed.description === "Discount" && entry.parsed.amount < 0));
}

async function updateInvoiceDiscount(
  supabase: SupabaseClient,
  staff: InvoiceActor,
  shipmentId: string,
  action: "apply" | "remove",
  code?: InvoiceDiscountCode,
  body: Record<string, unknown> = {},
) {
  if (staff.role !== "admin") {
    return NextResponse.json({ error: "Only an administrator can apply or remove invoice discounts", code: "ADMIN_ACTOR_REQUIRED" }, { status: 403 });
  }
  if (!shipmentId || (action === "apply" && (typeof code !== "string" || !Object.hasOwn(INVOICE_DISCOUNTS, code)))) {
    return NextResponse.json({ error: "A valid shipment and discount are required" }, { status: 400 });
  }

  const { shipment, checkin } = await invoiceContext(supabase, shipmentId);
  if (action === "apply" && code) {
    const requiredPort = "requiredPort" in INVOICE_DISCOUNTS[code] ? INVOICE_DISCOUNTS[code].requiredPort : undefined;
    const customer = Array.isArray(shipment.numero_cliente) ? shipment.numero_cliente[0] : shipment.numero_cliente;
    const customerPort = normalizeFerryPort((customer as { puerto?: string | null } | null)?.puerto);
    if (requiredPort && customerPort !== requiredPort) {
      const portLabel = requiredPort === FERRY_PORT.SAN_PEDRO_SULA ? "San Pedro Sula" : "Tegucigalpa";
      return NextResponse.json({ error: `This discount is only available for customers routed to ${portLabel}.` }, { status: 409 });
    }
  }

  const storedSubtotal = shipment.billing_subtotal == null ? Number.NaN : Number(shipment.billing_subtotal);
  if (!Number.isFinite(storedSubtotal) || storedSubtotal < 0) {
    throw new InvoiceBillingError(409, "INVOICE_BILLING_REVIEW_REQUIRED", "This invoice requires an explicit billing review before it can be changed");
  }
  const currentSubtotal = roundMoney(storedSubtotal);
  const priorCharges = chargeLines(checkin?.cargos_adicionales);
  const removable = discountEntries(priorCharges);
  let discountAmount = 0;
  let nextCharges = priorCharges;
  let resultCode: InvoiceDiscountCode | null = null;

  if (action === "remove") {
    if (removable.length === 0) return NextResponse.json({ error: "No invoice discount is currently applied" }, { status: 409 });
    const removedSignedAmount = roundMoney(removable.reduce((sum, entry) => sum + entry.parsed.amount, 0));
    discountAmount = roundMoney(Math.abs(removedSignedAmount));
    const removableIndexes = new Set(removable.map((entry) => entry.index));
    nextCharges = priorCharges.filter((_, index) => !removableIndexes.has(index));
    resultCode = removable.find((entry) => entry.discount)?.discount?.code || null;
  } else {
    if (removable.length > 0) return NextResponse.json({ error: "Remove the current discount before applying a different one" }, { status: 409 });
    const consolidationAmount = roundMoney(priorCharges.reduce((sum, label) => {
      const parsed = parseInvoiceChargeLine(label);
      return /consolidat/i.test(parsed.description) ? sum + Math.max(0, parsed.amount) : sum;
    }, 0));
    const handlingAmount = roundMoney(priorCharges.reduce((sum, label) => {
      const parsed = parseInvoiceChargeLine(label);
      return /handling\s+fees?/i.test(parsed.description) ? sum + Math.max(0, parsed.amount) : sum;
    }, 0));
    const definition = INVOICE_DISCOUNTS[code!];
    // Shipping discounts exclude explicitly named operational/consolidation fees. The RPC
    // remains the sole authority for the resulting snapshot and handling calculation.
    const eligibleSubtotal = definition.scope === "shipping"
      ? Math.max(0, currentSubtotal - consolidationAmount - handlingAmount)
      : currentSubtotal;
    discountAmount = roundMoney(Math.min(currentSubtotal, eligibleSubtotal) * definition.rate);
    if (discountAmount <= 0) return NextResponse.json({ error: "This invoice has no eligible amount for the selected discount" }, { status: 409 });
    nextCharges = [...priorCharges, formatInvoiceDiscountLine(code!, discountAmount)];
    resultCode = code!;
  }

  const row = await applyInvoiceBillingChange(supabase, {
    invoiceId: shipment.id,
    actorId: staff.user.id,
    operation: action === "apply" ? "apply_discount" : "remove_discount",
    extrasDelta: action === "apply" ? -discountAmount : discountAmount,
    checkinId: checkin?.id || null,
    charges: chargeText(nextCharges),
    expectedTotal: expectedTotal(body) ?? shipment.billing_total,
  });
  return resultResponse(row, { action, discountCode: resultCode, discountAmount });
}

async function updateHandling(
  supabase: SupabaseClient,
  staff: InvoiceActor,
  shipmentId: string,
  enabled: boolean,
  body: Record<string, unknown>,
) {
  if (staff.role !== "admin") return NextResponse.json({ error: "Only an administrator can change handling-fee settings", code: "ADMIN_ACTOR_REQUIRED" }, { status: 403 });
  const { shipment, checkin } = await invoiceContext(supabase, shipmentId);
  const row = await applyInvoiceBillingChange(supabase, {
    invoiceId: shipment.id,
    actorId: staff.user.id,
    operation: "toggle_handling",
    handlingEnabled: enabled,
    checkinId: checkin?.id || null,
    charges: chargeText(chargeLines(checkin?.cargos_adicionales)),
    expectedTotal: expectedTotal(body) ?? shipment.billing_total,
  });
  return resultResponse(row);
}

async function applySignedAdjustment(
  supabase: SupabaseClient,
  staff: InvoiceActor,
  body: Record<string, unknown>,
) {
  const shipmentId = String(body.shipment_id || "").trim();
  const amount = Number(body.adjustment_amount);
  const description = String(body.adjustment_description || "").trim().replace(/,/g, " ");
  if (!shipmentId || !Number.isFinite(amount) || amount === 0 || !description || description.length > 200) {
    return NextResponse.json({ error: "shipment_id, a nonzero finite adjustment_amount, and an adjustment_description of 200 characters or fewer are required" }, { status: 400 });
  }
  if (staff.role !== "admin" && amount < 0) {
    return NextResponse.json({ error: "Staff cannot waive or reduce invoice charges", code: "ADMIN_ACTOR_REQUIRED" }, { status: 403 });
  }
  const expected = expectedTotal(body);
  if (expected === null) return NextResponse.json({ error: "expected_total is required for a signed invoice adjustment" }, { status: 400 });
  const { shipment, checkin } = await invoiceContext(supabase, shipmentId);
  const signedAmount = roundMoney(amount);
  if (signedAmount === 0) return NextResponse.json({ error: "adjustment_amount must be at least one cent" }, { status: 400 });
  const sign = signedAmount < 0 ? "-" : "+";
  const charge = `${description} (${sign}$${Math.abs(signedAmount).toFixed(2)})`;
  const row = await applyInvoiceBillingChange(supabase, {
    invoiceId: shipment.id,
    actorId: staff.user.id,
    operation: "adjust_extra",
    extrasDelta: signedAmount,
    checkinId: checkin?.id || null,
    charges: chargeText([...chargeLines(checkin?.cargos_adicionales), charge]),
    expectedTotal: expected,
  });
  return resultResponse(row, { adjustmentAmount: signedAmount, adjustmentDescription: description });
}

async function reviewBilling(
  supabase: SupabaseClient,
  staff: InvoiceActor,
  body: Record<string, unknown>,
) {
  if (staff.role !== "admin") return NextResponse.json({ error: "Only an administrator can perform billing review", code: "ADMIN_ACTOR_REQUIRED" }, { status: 403 });
  const shipmentId = String(body.shipment_id || "").trim();
  const review = body.billing_review;
  if (!shipmentId || !review || typeof review !== "object" || Array.isArray(review)) {
    return NextResponse.json({ error: "shipment_id and billing_review are required" }, { status: 400 });
  }
  const input = review as { base?: unknown; rate?: unknown; handling_enabled?: unknown };
  const base = Number(input.base);
  const rate = Number(input.rate);
  if (input.base == null || String(input.base).trim() === "" || input.rate == null || String(input.rate).trim() === "" || !Number.isFinite(base) || base < 0 || !Number.isFinite(rate) || rate < 0 || rate > 1 || typeof input.handling_enabled !== "boolean") {
    return NextResponse.json({ error: "billing_review.base must be nonnegative, rate must be between zero and one, and handling_enabled must be boolean" }, { status: 400 });
  }
  const { shipment, checkin } = await invoiceContext(supabase, shipmentId);
  const row = await applyInvoiceBillingChange(supabase, {
    invoiceId: shipment.id,
    actorId: staff.user.id,
    operation: "review",
    handlingEnabled: input.handling_enabled,
    reviewBase: base,
    reviewRate: rate,
    checkinId: checkin?.id || null,
    charges: chargeText(chargeLines(checkin?.cargos_adicionales)),
    expectedTotal: expectedTotal(body) ?? shipment.billing_total,
  });
  return resultResponse(row, { billingReview: { base, rate, handling_enabled: input.handling_enabled } });
}

export async function POST(request: Request) {
  try {
    const supabase = adminClient();
    const staff = await requireInvoiceActor(request, supabase);
    const body = await request.json() as Record<string, unknown>;
    return await addCatalogItem(supabase, staff, body);
  } catch (error) {
    return billingErrorResponse(error);
  }
}

export async function PATCH(request: Request) {
  try {
    const supabase = adminClient();
    const staff = await requireInvoiceActor(request, supabase);
    const body = await request.json() as Record<string, unknown>;
    const shipmentId = String(body.shipment_id || "").trim();
    if (body.billing_review !== undefined) return await reviewBilling(supabase, staff, body);
    if (body.adjustment_amount !== undefined || body.adjustment_description !== undefined) return await applySignedAdjustment(supabase, staff, body);
    if (body.discount_action === "apply" || body.discount_action === "remove") {
      return await updateInvoiceDiscount(supabase, staff, shipmentId, body.discount_action, body.discount_code as InvoiceDiscountCode | undefined, body);
    }
    const handlingEnabled = typeof body.handling_enabled === "boolean"
      ? body.handling_enabled
      : body.tax_enabled;
    if (typeof handlingEnabled !== "boolean") return NextResponse.json({ error: "Shipment and handling-fee setting are required" }, { status: 400 });
    if (!shipmentId) return NextResponse.json({ error: "Shipment and handling-fee setting are required" }, { status: 400 });
    return await updateHandling(supabase, staff, shipmentId, handlingEnabled, body);
  } catch (error) {
    return billingErrorResponse(error);
  }
}
