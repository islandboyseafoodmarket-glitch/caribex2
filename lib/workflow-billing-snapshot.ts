import { calculateBaseHandling } from "./invoice-handling";
import { HANDLING_FEE_RATE, parseInvoiceChargeLine } from "./invoice-pricing";
import {
  calculateWorkflowBilling,
  isConsolidationFeeCharge,
  type WorkflowBillingInput,
  type WorkflowBillingPricing,
  type WorkflowBillingResult,
} from "./workflow-billing";

export const WORKFLOW_BILLING_CALCULATION_VERSION = "base-v2" as const;

export type WorkflowBillingLine = {
  type: "BASE" | "EXTRA";
  description: string;
  amount: number;
};

export type WorkflowBillingSnapshot = {
  billing_base_snapshot: number;
  billing_extras_snapshot: number;
  handling_enabled: boolean;
  handling_rate_snapshot: number;
  billing_calculation_version: typeof WORKFLOW_BILLING_CALCULATION_VERSION;
  billing_calculated_at: string;
  billing_lines: WorkflowBillingLine[];
  billing_subtotal: number;
  billing_tax: number;
  billing_total: number;
};

export type WorkflowBillingSnapshotInput = WorkflowBillingInput & {
  handlingEnabled?: boolean;
  calculatedAt?: string;
};

function validHandlingRate(value: unknown) {
  const rate = Number(value);
  return Number.isFinite(rate) && rate >= 0 && rate <= 1 ? rate : HANDLING_FEE_RATE;
}

function chargeLines(raw: unknown, removeConsolidationFee: boolean): WorkflowBillingLine[] {
  return String(raw ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean)
    .flatMap((value) => {
      const parsed = parseInvoiceChargeLine(value);
      if (removeConsolidationFee && isConsolidationFeeCharge(value)) return [];
      // A zero-valued Handling marker is represented by handling_enabled/rate,
      // not as a second numeric extra line.
      if (parsed.amount === 0 && parsed.description.trim().toLowerCase() === "handling fees") return [];
      return [{ type: "EXTRA" as const, description: parsed.description.trim(), amount: parsed.amount }];
    });
}

/** Build the complete persisted billing snapshot for a new physical shipment. */
export function buildWorkflowBillingSnapshot(input: WorkflowBillingSnapshotInput): WorkflowBillingSnapshot | null {
  const handlingEnabled = input.handlingEnabled ?? true;
  const handlingRate = validHandlingRate(input.pricing?.handlingFeeRate);
  const billing = calculateWorkflowBilling({ ...input, handlingEnabled, pricing: { ...(input.pricing || {}), handlingFeeRate: handlingRate } });
  if (!billing) return null;
  const lines: WorkflowBillingLine[] = [
    { type: "BASE", description: "Freight base", amount: billing.base },
    ...chargeLines(input.cargos_adicionales, Boolean(input.parent_box_id)),
  ];
  const extras = lines.filter((line) => line.type === "EXTRA").reduce((sum, line) => sum + line.amount, 0);
  // Re-run the shared cent-safe calculation using the exact snapshot inputs so
  // persisted amounts are the same amounts exposed to the billing RPC.
  const amounts = calculateBaseHandling({ base: billing.base, extras, handlingEnabled, handlingRate });
  return {
    billing_base_snapshot: billing.base,
    billing_extras_snapshot: amounts.subtotal - billing.base,
    handling_enabled: handlingEnabled,
    handling_rate_snapshot: handlingRate,
    billing_calculation_version: WORKFLOW_BILLING_CALCULATION_VERSION,
    billing_calculated_at: input.calculatedAt || new Date().toISOString(),
    billing_lines: lines,
    billing_subtotal: amounts.subtotal,
    billing_tax: amounts.tax,
    billing_total: amounts.total,
  };
}

export function snapshotFromWorkflowBilling(
  billing: WorkflowBillingResult,
  input: Pick<WorkflowBillingInput, "cargos_adicionales" | "parent_box_id" | "pricing"> & { handlingEnabled: boolean },
  calculatedAt = new Date().toISOString(),
): WorkflowBillingSnapshot {
  const handlingRate = validHandlingRate(input.pricing?.handlingFeeRate);
  const lines: WorkflowBillingLine[] = [
    { type: "BASE", description: "Freight base", amount: billing.base },
    ...chargeLines(input.cargos_adicionales, Boolean(input.parent_box_id)),
  ];
  const extras = lines.filter((line) => line.type === "EXTRA").reduce((sum, line) => sum + line.amount, 0);
  const amounts = calculateBaseHandling({ base: billing.base, extras, handlingEnabled: input.handlingEnabled, handlingRate });
  return {
    billing_base_snapshot: billing.base,
    billing_extras_snapshot: amounts.subtotal - billing.base,
    handling_enabled: input.handlingEnabled,
    handling_rate_snapshot: handlingRate,
    billing_calculation_version: WORKFLOW_BILLING_CALCULATION_VERSION,
    billing_calculated_at: calculatedAt,
    billing_lines: lines,
    billing_subtotal: amounts.subtotal,
    billing_tax: amounts.tax,
    billing_total: amounts.total,
  };
}

export type { WorkflowBillingPricing };
