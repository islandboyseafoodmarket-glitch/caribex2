import { HANDLING_FEE_RATE, CUBIC_FOOT_RATE, CONSOLIDATION_UNIT_PRICE } from "./invoice-pricing";
import type { SupabaseClient } from "@supabase/supabase-js";

export type InvoicePricingSettings = {
  handlingFeeRate: number;
  businessCubicFootRate: number;
  prepaidCubicFootRate: number;
  fragileCubicFootRate: number;
  consolidationFee: number;
};

export const FALLBACK_INVOICE_PRICING_SETTINGS: InvoicePricingSettings = {
  handlingFeeRate: HANDLING_FEE_RATE,
  businessCubicFootRate: CUBIC_FOOT_RATE,
  prepaidCubicFootRate: CUBIC_FOOT_RATE,
  fragileCubicFootRate: 25,
  consolidationFee: CONSOLIDATION_UNIT_PRICE,
};

export async function getInvoicePricingSettings(supabase: SupabaseClient): Promise<InvoicePricingSettings> {
  const { data, error } = await supabase
    .from("invoice_pricing_settings")
    .select("handling_fee_percent, business_cubic_foot_rate, prepaid_cubic_foot_rate, fragile_cubic_foot_rate, consolidation_fee")
    .eq("id", true)
    .maybeSingle();
  if (error) throw error;
  if (!data) return FALLBACK_INVOICE_PRICING_SETTINGS;
  const rawConsolidationFee = data.consolidation_fee;
  const parsedConsolidationFee = rawConsolidationFee === null || rawConsolidationFee === undefined
    ? Number.NaN
    : typeof rawConsolidationFee === "string"
    ? rawConsolidationFee.trim() === "" ? Number.NaN : Number(rawConsolidationFee)
    : Number(rawConsolidationFee);
  const rawHandlingPercent = data.handling_fee_percent;
  const handlingPercent = rawHandlingPercent == null || String(rawHandlingPercent).trim() === ""
    ? Number.NaN : Number(rawHandlingPercent);
  return {
    handlingFeeRate: Number.isFinite(handlingPercent) && handlingPercent >= 0 && handlingPercent <= 100
      ? handlingPercent / 100
      : FALLBACK_INVOICE_PRICING_SETTINGS.handlingFeeRate,
    businessCubicFootRate: Number(data.business_cubic_foot_rate) || FALLBACK_INVOICE_PRICING_SETTINGS.businessCubicFootRate,
    prepaidCubicFootRate: Number(data.prepaid_cubic_foot_rate) || FALLBACK_INVOICE_PRICING_SETTINGS.prepaidCubicFootRate,
    fragileCubicFootRate: Number(data.fragile_cubic_foot_rate) || FALLBACK_INVOICE_PRICING_SETTINGS.fragileCubicFootRate,
    consolidationFee: Number.isFinite(parsedConsolidationFee) && parsedConsolidationFee >= 0
      ? parsedConsolidationFee
      : FALLBACK_INVOICE_PRICING_SETTINGS.consolidationFee,
  };
}
