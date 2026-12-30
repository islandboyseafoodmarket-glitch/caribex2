import { NextResponse } from "next/server";
import { invalidInvoiceChargeLines, parseInvoiceChargeLine, roundMoney } from "@/lib/invoice-pricing";
import { getInvoicePricingSettings } from "@/lib/invoice-settings-server";
import { formatConsolidationFeeCharge } from "@/lib/workflow-billing";
import {
  adminClient,
  billingErrorResponse,
  createManualInvoiceV2,
  InvoiceBillingError,
  requireInvoiceActor,
  type InvoiceActor,
} from "@/lib/invoice-billing-server";
import type { SupabaseClient } from "@supabase/supabase-js";

const BILLING_LINE_TYPES = ["BASE", "EXTRA", "DISCOUNT", "LATE_FEE"] as const;
type BillingLineType = typeof BILLING_LINE_TYPES[number];
type BillingLine = { type: BillingLineType; description: string; amount: number };

type CustomItem = {
  description?: unknown;
  quantity?: unknown;
  unitPrice?: unknown;
  type?: unknown;
  billing_type?: unknown;
  billingType?: unknown;
  classification?: unknown;
};

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isConsolidationDescription(description: string) {
  return /^consolidation(?:\s+fee)?(?:\s+×\s+\d+)?$/i.test(description.trim());
}

function repriceConsolidationChargeLine(line: string, consolidationFee: number) {
  const parsed = parseInvoiceChargeLine(line);
  if (!isConsolidationDescription(parsed.description)) return line;
  const quantityMatch = parsed.description.match(/×\s*(\d+)\s*$/i);
  const quantity = quantityMatch ? Number(quantityMatch[1]) : 1;
  if (!Number.isInteger(quantity) || quantity < 1) return line;
  return formatConsolidationFeeCharge(roundMoney(consolidationFee * quantity));
}

function isConfiguredZeroConsolidationLine(line: string, consolidationFee: number) {
  const parsed = parseInvoiceChargeLine(line);
  return consolidationFee === 0 && isConsolidationDescription(parsed.description) && parsed.amount === 0;
}

function parseLineType(item: CustomItem): BillingLineType {
  const raw = item.billing_type ?? item.billingType ?? item.classification ?? item.type;
  if (raw === undefined || raw === null || String(raw).trim() === "") return "BASE";
  const normalized = String(raw).trim().toUpperCase();
  if ((BILLING_LINE_TYPES as readonly string[]).includes(normalized)) return normalized as BillingLineType;
  throw new InvoiceBillingError(400, "INVALID_BILLING_INPUT", "Custom item billing type must be BASE, EXTRA, DISCOUNT, or LATE_FEE");
}

function billingLineFromCharge(line: string): BillingLine {
  const parsed = parseInvoiceChargeLine(line);
  return { type: "BASE", description: parsed.description, amount: parsed.amount };
}

function signedAmount(type: BillingLineType, amount: number) {
  return type === "DISCOUNT" ? -amount : amount;
}

function summarizeLines(lines: BillingLine[]) {
  const base = roundMoney(lines.filter((line) => line.type === "BASE").reduce((sum, line) => sum + line.amount, 0));
  const extras = roundMoney(lines.filter((line) => line.type === "EXTRA" || line.type === "LATE_FEE" || line.type === "DISCOUNT").reduce((sum, line) => sum + line.amount, 0));
  return { base, extras, subtotal: roundMoney(base + extras) };
}

async function createManualInvoice(supabase: SupabaseClient, staff: InvoiceActor, body: Record<string, unknown>) {
  const customerId = String(body.customer_id || "").trim();
  const tracking = String(body.tracking || `MANUAL-${Date.now()}`).trim().toUpperCase();
  const chargeLines = String(body.additional_charges || "").split(",").map((line) => line.trim()).filter(Boolean);
  const customItems: CustomItem[] = Array.isArray(body.custom_items) ? body.custom_items.filter(isObject) as CustomItem[] : [];
  if (Array.isArray(body.custom_items) && customItems.length !== body.custom_items.length) {
    return NextResponse.json({ error: "Each custom item needs a description, quantity, and positive unit price" }, { status: 400 });
  }

  const pricing = await getInvoicePricingSettings(supabase);
  const customLines: { charge: string; billing: BillingLine }[] = [];
  for (const item of customItems) {
    const description = String(item.description || "").trim().replace(/,/g, " ");
    const quantity = Math.floor(Number(item.quantity));
    const unitPrice = Number(item.unitPrice);
    if (!description || !Number.isFinite(quantity) || quantity < 1 || !Number.isFinite(unitPrice) || unitPrice <= 0) {
      return NextResponse.json({ error: "Each custom item needs a description, quantity, and positive unit price" }, { status: 400 });
    }
    const type = parseLineType(item);
    if (staff.role !== "admin" && type !== "BASE") return NextResponse.json({ error: "Only an administrator can exempt or discount a manual invoice line", code: "ADMIN_ACTOR_REQUIRED" }, { status: 403 });
    const amount = roundMoney(quantity * unitPrice);
    customLines.push({
      charge: `${description} × ${quantity} (+$${amount.toFixed(2)})`,
      billing: { type, description: `${description} × ${quantity}`, amount: signedAmount(type, amount) },
    });
  }

  const allChargeLines = chargeLines.map((line) => repriceConsolidationChargeLine(line, pricing.consolidationFee));
  const fragileChargeLine = allChargeLines.find((line) => /fragile shipment|fragile.*cubic|cargo por envio fragil/i.test(line));
  if (fragileChargeLine) return NextResponse.json({ error: "Fragile shipment charges can only be selected and calculated during Check In." }, { status: 400 });
  const invalidCharges = invalidInvoiceChargeLines(allChargeLines).filter((line) => !isConfiguredZeroConsolidationLine(line, pricing.consolidationFee));
  if (invalidCharges.length) return NextResponse.json({ error: `Each selected charge needs a positive amount: ${invalidCharges.join(", ")}` }, { status: 400 });

  const chargeText = [...allChargeLines, ...customLines.map((line) => line.charge)];
  const invoiceNote = String(body.description ?? "").trim();
  const description = invoiceNote || chargeText.map((line) => parseInvoiceChargeLine(line).description).join(", ") || "Manual invoice";
  const approvalStatus = invoiceNote ? "PENDING" : "APPROVED";
  if (!customerId) return NextResponse.json({ error: "Select a customer" }, { status: 400 });
  if (!chargeText.length) return NextResponse.json({ error: "Add a catalog item, operational extra, or custom line item" }, { status: 400 });

  const { data: customer, error: customerError } = await supabase
    .from("numero_cliente")
    .select("id, numero_cliente, nombre")
    .eq("id", customerId)
    .maybeSingle();
  if (customerError) throw customerError;
  if (!customer) return NextResponse.json({ error: "Customer not found" }, { status: 404 });

  const billingLines: BillingLine[] = [
    ...allChargeLines.map(billingLineFromCharge),
    ...customLines.map((line) => line.billing),
  ];
  const totals = summarizeLines(billingLines);
  if (totals.subtotal <= 0) return NextResponse.json({ error: "The selected items do not have a billable amount" }, { status: 400 });

  // Existing staff manual invoices always bill every selected line as BASE. A caller
  // may opt into a typed classification for a specific custom item; no description
  // heuristics exempt operational/manual items.
  const enabled = staff.role === "admin" && typeof body.tax_enabled === "boolean" ? body.tax_enabled : true;
  const shipment = await createManualInvoiceV2(supabase, {
    actorId: staff.user.id,
    customerId,
    tracking,
    description,
    base: totals.base,
    extras: totals.extras,
    enabled,
    rate: pricing.handlingFeeRate,
    charges: chargeText.join(", ") || null,
    lines: billingLines,
    approvalStatus,
  });

  return NextResponse.json({ ok: true, shipment });
}

export async function POST(request: Request) {
  try {
    const supabase = adminClient();
    const staff = await requireInvoiceActor(request, supabase);
    const body = await request.json() as Record<string, unknown>;
    return await createManualInvoice(supabase, staff, body);
  } catch (error) {
    return billingErrorResponse(error, "Could not create manual invoice");
  }
}
