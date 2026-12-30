import {
  CUBIC_FOOT_RATE,
  HANDLING_FEE_RATE,
  MINIMUM_PACKAGE_CHARGE,
  CONSOLIDATION_UNIT_PRICE,
  parseInvoiceChargeLine,
} from "./invoice-pricing";
import { calculateBaseHandling } from "./invoice-handling";

export type WorkflowBillingPricing = {
  handlingFeeRate?: number;
  businessCubicFootRate?: number;
  prepaidCubicFootRate?: number;
  fragileCubicFootRate?: number;
  consolidationFee?: number;
};

export type WorkflowBillingInput = {
  tipo_paquete?: unknown;
  parent_box_id?: unknown;
  alto?: unknown;
  ancho?: unknown;
  largo?: unknown;
  cargos_adicionales?: unknown;
  tipo_cuenta?: unknown;
  prepaid_rate_per_cubic_foot?: unknown;
  pricing?: WorkflowBillingPricing;
  /** Explicit persisted choice for new invoices; legacy callers retain marker behavior. */
  handlingEnabled?: boolean;
};

export type WorkflowBillingResult = {
  subtotal: number;
  tax: number;
  total: number;
  base: number;
  handlingCharge: number;
  volumeFt3: number;
};

export const CONSOLIDATION_FEE_DESCRIPTION = "Consolidation fee";

function normalized(value: unknown) {
  return String(value || "").trim().toUpperCase();
}

function normalizedDescription(value: unknown) {
  return String(value || "").replace(/\s+/g, " ").trim().toLowerCase();
}

function hasParentBox(value: unknown) {
  return value !== null && value !== undefined && String(value).trim().length > 0;
}

/** Returns the configured consolidation fee, accepting zero but rejecting invalid values. */
export function normalizedConsolidationFee(value: unknown) {
  if (value === null || value === undefined || (typeof value === "string" && !value.trim())) return CONSOLIDATION_UNIT_PRICE;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : CONSOLIDATION_UNIT_PRICE;
}

/** Recognizes current and legacy consolidation labels without depending on their amount formatting. */
export function isConsolidationFeeCharge(label: unknown) {
  const parsed = parseInvoiceChargeLine(String(label || ""));
  return normalizedDescription(parsed.description) === normalizedDescription(CONSOLIDATION_FEE_DESCRIPTION);
}

export function formatConsolidationFeeCharge(value: unknown) {
  return `${CONSOLIDATION_FEE_DESCRIPTION} (+$${normalizedConsolidationFee(value).toFixed(2)})`;
}

function extrasAndHandling(raw: unknown, removeConsolidationFee: boolean) {
  const extras = String(raw || "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
  let extrasAmount = 0;
  let handlingSelected = false;

  for (const extra of extras) {
    const parsed = parseInvoiceChargeLine(extra);
    if (removeConsolidationFee && isConsolidationFeeCharge(extra)) continue;
    if (normalizedDescription(parsed.description) === "handling fees" && parsed.amount === 0) {
      handlingSelected = true;
      continue;
    }
    extrasAmount += parsed.amount;
  }

  return { extrasAmount, handlingSelected };
}

function positiveNumber(value: unknown, fallback: number) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function calculateWorkflowBilling(input: WorkflowBillingInput): WorkflowBillingResult | null {
  const type = normalized(input.tipo_paquete);
  const isBoxItem = type.includes("BOX") || type.includes("CAJA");
  const isPackage = type.includes("PACKAGE") || type.includes("PAQUETE");
  if (!isBoxItem && !isPackage) return null;

  const isConsolidatedPackage = isPackage && hasParentBox(input.parent_box_id);
  let base: number;
  let volumeFt3 = 0;
  const rawExtras = String(input.cargos_adicionales || "");
  const isFragile = rawExtras.includes("Fragile shipment");
  const accountType = String(input.tipo_cuenta || "").toLowerCase();
  const pricing = input.pricing || {};
  const standardRate = positiveNumber(pricing.businessCubicFootRate, CUBIC_FOOT_RATE);
  const prepaidRate = positiveNumber(pricing.prepaidCubicFootRate, standardRate);
  const fragileRate = positiveNumber(pricing.fragileCubicFootRate, 25);
  const isPrepaid = accountType.includes("prepaid") || accountType.includes("prepago");
  const isBusiness = accountType.includes("business") || accountType.includes("negocio") || accountType.includes("empresa");
  const accountRate = isPrepaid
    ? positiveNumber(input.prepaid_rate_per_cubic_foot, prepaidRate)
    : isBusiness ? standardRate : CUBIC_FOOT_RATE;
  const volumeRate = isFragile ? fragileRate : accountRate;
  if (isConsolidatedPackage) {
    base = normalizedConsolidationFee(pricing.consolidationFee);
  } else if (isPackage) {
    const height = Number(input.alto);
    const width = Number(input.ancho);
    const length = Number(input.largo);
    if ([height, width, length].every((value) => Number.isFinite(value) && value > 0)) {
      volumeFt3 = (length * width * height) / 1728;
      base = Math.max(MINIMUM_PACKAGE_CHARGE, volumeFt3 * volumeRate);
    } else {
      base = isFragile ? fragileRate : MINIMUM_PACKAGE_CHARGE;
    }
  } else {
    const height = Number(input.alto);
    const width = Number(input.ancho);
    const length = Number(input.largo);
    if (![height, width, length].every((value) => Number.isFinite(value) && value > 0)) return null;
    volumeFt3 = (length * width * height) / 1728;
    if (!Number.isFinite(volumeFt3) || volumeFt3 <= 0) return null;
    base = Math.max(MINIMUM_PACKAGE_CHARGE, volumeFt3 * volumeRate);
  }

  const { extrasAmount, handlingSelected } = extrasAndHandling(input.cargos_adicionales, isConsolidatedPackage);
  const amounts = calculateBaseHandling({
    base,
    extras: extrasAmount,
    handlingEnabled: input.handlingEnabled ?? handlingSelected,
    handlingRate: pricing.handlingFeeRate ?? HANDLING_FEE_RATE,
  });
  return { subtotal: amounts.subtotal, tax: amounts.tax, total: amounts.total, base, handlingCharge: amounts.handlingCharge, volumeFt3 };
}

export function isBox(input: WorkflowBillingInput) {
  const type = normalized(input.tipo_paquete);
  return type.includes("BOX") || type.includes("CAJA");
}
