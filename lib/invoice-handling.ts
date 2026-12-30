import { HANDLING_FEE_RATE } from "./invoice-pricing";

function decimalRatio(value: number): { numerator: bigint; denominator: bigint } {
  if (!Number.isFinite(value)) throw new Error("Invoice amounts must be finite");
  const negative = value < 0;
  const [coefficient, exponentText = "0"] = Math.abs(value).toString().toLowerCase().split("e");
  const [integer, fraction = ""] = coefficient.split(".");
  let numerator = BigInt(integer + fraction);
  let denominator = BigInt(1);
  const scale = fraction.length - Number(exponentText);
  for (let index = 0; index < Math.abs(scale); index += 1) {
    if (scale > 0) denominator *= BigInt(10);
    else numerator *= BigInt(10);
  }
  return { numerator: negative ? -numerator : numerator, denominator };
}

function centsFromRatio(numerator: bigint, denominator: bigint): number {
  const negative = numerator < BigInt(0);
  const magnitude = (negative ? -numerator : numerator) * BigInt(100);
  const quotient = magnitude / denominator;
  const remainder = magnitude % denominator;
  const rounded = quotient + (remainder * BigInt(2) >= denominator ? BigInt(1) : BigInt(0));
  const cents = Number(negative ? -rounded : rounded);
  if (!Number.isSafeInteger(cents)) throw new Error("Invoice amount exceeds safe currency range");
  return cents;
}

export function currencyCents(value: number): number {
  const ratio = decimalRatio(value);
  return centsFromRatio(ratio.numerator, ratio.denominator);
}

/** Sum decimal saved values exactly, then round once; never round each member. */
export function sumCurrencyAmounts(values: readonly number[]): number {
  let numerator = BigInt(0);
  let denominator = BigInt(1);
  for (const value of values) {
    const ratio = decimalRatio(value);
    if (ratio.denominator > denominator) {
      numerator *= ratio.denominator / denominator;
      denominator = ratio.denominator;
    }
    numerator += ratio.numerator * (denominator / ratio.denominator);
  }
  return centsFromRatio(numerator, denominator) / 100;
}

export type BaseHandlingInput = {
  base: number;
  extras?: number;
  handlingEnabled: boolean;
  handlingRate?: number;
};

/** New/repriced charges only. Historical display must use saved invoice amounts. */
export function calculateBaseHandling({ base, extras = 0, handlingEnabled, handlingRate = HANDLING_FEE_RATE }: BaseHandlingInput) {
  if (base < 0 || !Number.isFinite(base) || !Number.isFinite(extras)) {
    throw new Error("A valid nonnegative base and finite extras are required");
  }
  if (typeof handlingEnabled !== "boolean") throw new Error("Handling selection must be explicit");
  if (!Number.isFinite(handlingRate) || handlingRate < 0 || handlingRate > 1) {
    throw new Error("Handling rate must be between zero and one");
  }
  const baseRatio = decimalRatio(base);
  const extrasRatio = decimalRatio(extras);
  const subtotalCents = centsFromRatio(
    baseRatio.numerator * extrasRatio.denominator + extrasRatio.numerator * baseRatio.denominator,
    baseRatio.denominator * extrasRatio.denominator,
  );
  if (subtotalCents < 0) throw new Error("Credits cannot make the invoice subtotal negative");
  const rateRatio = decimalRatio(handlingRate);
  const handlingCents = handlingEnabled
    ? centsFromRatio(baseRatio.numerator * rateRatio.numerator, baseRatio.denominator * rateRatio.denominator)
    : 0;
  const totalCents = subtotalCents + handlingCents;
  if (!Number.isSafeInteger(totalCents)) throw new Error("Invoice total exceeds safe currency range");
  return {
    base,
    subtotal: subtotalCents / 100,
    tax: handlingCents / 100,
    total: totalCents / 100,
    handlingCharge: handlingCents / 100,
    handlingRate,
    handlingEnabled,
  };
}
