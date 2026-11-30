export type CarrierType = "fedex" | "ups" | "dhl" | "usps" | "amazon" | "shein" | "speedx" | "swiftx" | "yanwen" | "gofo" | "caribex" | "unknown";

export interface CarrierInfo {
  carrier: CarrierType;
  trackingNumber: string;
  confidence: number;
  serviceLevel?: string;
}

function isValidUpsCheckDigit(value: string): boolean {
  if (!/^1Z[A-Z0-9]{16}$/.test(value)) return false;
  const body = value.slice(2, -1);
  const checkDigit = Number(value[value.length - 1]);
  let sum = 0;
  for (let index = body.length - 1, weight = 2; index >= 0; index--, weight = weight === 2 ? 1 : 2) {
    const code = body.charCodeAt(index);
    const numericValue = code >= 48 && code <= 57
      ? code - 48
      : ((code - 65 + 2) % 10);
    sum += numericValue * weight;
  }
  return (10 - (sum % 10)) % 10 === checkDigit;
}

function isValidUspsCheckDigit(value: string): boolean {
  if (!/^\d{20}$|^\d{22}$/.test(value)) return false;
  const body = value.slice(0, -1);
  const checkDigit = Number(value[value.length - 1]);
  // USPS IMpb uses alternating 3/1 weights starting at the rightmost
  // data digit, immediately before the check digit.
  const sum = body
    .split("")
    .reverse()
    .reduce((total, digit, index) => total + Number(digit) * (index % 2 === 0 ? 3 : 1), 0);
  return (10 - (sum % 10)) % 10 === checkDigit;
}

function extractUspsTracking(cleanBarcode: string): string | null {
  // Use lookahead so adjacent/overlapping identifiers are both examined.
  // Some USPS payloads place a 95-series secondary ID directly before the
  // customer-facing 92/93/94-series tracking number.
  const candidates = Array.from(
    cleanBarcode.matchAll(/(?=((?:92|93|94|95)\d{18}(?:\d{2})?))/g),
    (match) => match[1],
  );
  if (!candidates.length) return null;
  return candidates.sort((a, b) => {
    const printedDifference = Number(/^9[23]/.test(b)) - Number(/^9[23]/.test(a));
    const validDifference = Number(isValidUspsCheckDigit(b)) - Number(isValidUspsCheckDigit(a));
    return printedDifference || validDifference || b.length - a.length;
  })[0];
}

function extractFedexTracking(cleanBarcode: string, rawBarcode: string): string | null {
  if (/^\d{12}$/.test(cleanBarcode)) return cleanBarcode;

  // FedEx barcodes can contain service/routing data before the customer-facing
  // number. The tracking number printed for lookup is the final 12 digits.
  const hasFedexMarker = rawBarcode.toUpperCase().includes("FEDEX") || /^96/.test(cleanBarcode);
  const isFedexPayloadLength = /^(?:15|20|22|34)$/.test(String(cleanBarcode.length)) && /^\d+$/.test(cleanBarcode);
  if (hasFedexMarker || isFedexPayloadLength) return cleanBarcode.slice(-12);

  return null;
}

/** Detect a carrier from the contents returned by a barcode scanner. */
export function detectCarrier(barcode: string): CarrierInfo {
  const rawBarcode = barcode.trim();
  if (rawBarcode.startsWith("{") && rawBarcode.endsWith("}")) {
    try {
      const parsed = JSON.parse(rawBarcode) as { tracking?: unknown };
      if (typeof parsed.tracking === "string" && parsed.tracking.trim()) {
        return detectCarrier(parsed.tracking);
      }
    } catch {
      // Continue with normal barcode extraction for non-JSON scanner output.
    }
  }

  // Scanners may return the whole label text, including spaces, hyphens,
  // or text such as "UPS GROUND TRACKING #:" around the actual number.
  const cleanBarcode = rawBarcode.toUpperCase().replace(/[^A-Z0-9]/g, "");

  // Caribex-generated manual labels use the stable 5-digit-2026-Caribex
  // tracking format. Preserve the printed value because it is also the
  // database lookup key and should display exactly as printed.
  const caribexManualLabel = rawBarcode.toUpperCase().match(/^\d{5}-2026-CARIBEX$/);
  if (caribexManualLabel) {
    return { carrier: "caribex", trackingNumber: caribexManualLabel[0], confidence: 100 };
  }

  // UPS: extract the standard 1Z format even when it is embedded in label text.
  const upsMatch = cleanBarcode.match(/1Z[A-Z0-9]{16}/);
  if (upsMatch) {
    const trackingNumber = upsMatch[0];
    return {
      carrier: "ups",
      trackingNumber,
      confidence: isValidUpsCheckDigit(trackingNumber) ? 99 : 90,
      serviceLevel: cleanBarcode.includes("UPSGROUND") ? "UPS Ground" : undefined,
    };
  }

  const explicitNumericUps = rawBarcode.toUpperCase().includes("UPS")
    ? cleanBarcode.match(/\d{24}|\d{20,22}/)
    : null;
  if (explicitNumericUps) {
    return { carrier: "ups", trackingNumber: explicitNumericUps[0], confidence: 96 };
  }

  // An explicit FedEx label marker or 96-series payload must win over a
  // USPS-looking sequence embedded in the longer carrier barcode.
  const explicitFedex = extractFedexTracking(cleanBarcode, rawBarcode);
  if ((rawBarcode.toUpperCase().includes("FEDEX") || /^96/.test(cleanBarcode)) && explicitFedex) {
    return { carrier: "fedex", trackingNumber: explicitFedex, confidence: cleanBarcode.length === 12 ? 94 : 88 };
  }

  // USPS labels may include routing data or secondary identifiers around the
  // customer-facing 20/22-digit tracking number. Extract only the selected
  // USPS sequence; never save the surrounding routing payload.
  const uspsTracking = extractUspsTracking(cleanBarcode);
  if (uspsTracking) return { carrier: "usps", trackingNumber: uspsTracking, confidence: isValidUspsCheckDigit(uspsTracking) ? 99 : 88 };
  if (/^[A-Z]{2}\d{9}US$/.test(cleanBarcode)) {
    return { carrier: "usps", trackingNumber: cleanBarcode, confidence: 92 };
  }

  // UPS also uses 24-digit numeric package identifiers on some labels.
  // This must run before the generic numeric FedEx fallback.
  if (/^\d{24}$/.test(cleanBarcode)) {
    return { carrier: "ups", trackingNumber: cleanBarcode, confidence: 92 };
  }

  // FedEx: the shipping label can encode a longer carrier barcode, while the
  // customer-facing tracking number is the final 12 digits (for example,
  // 8767 4172 2731 -> 876741722731).
  const fedexTracking = extractFedexTracking(cleanBarcode, rawBarcode);
  if (fedexTracking) {
    const confidence = cleanBarcode.length === 12 ? 94 : 88;
    return { carrier: "fedex", trackingNumber: fedexTracking, confidence };
  }

  // DHL Express: commonly ten numeric digits. This is intentionally below
  // USPS/FedEx rules because numeric-only formats can overlap.
  if (/^\d{10}$/.test(cleanBarcode)) {
    return { carrier: "dhl", trackingNumber: cleanBarcode, confidence: 85 };
  }

  // Amazon Logistics: TBA tracking numbers or an explicit Amazon QR payload.
  if (/^TBA\d{10,12}$/.test(cleanBarcode) || cleanBarcode.includes("AMAZON")) {
    return { carrier: "amazon", trackingNumber: cleanBarcode, confidence: 95 };
  }

  // SheIn uses multiple last-mile carriers, so a generic number cannot safely
  // identify it. Explicit SheIn payloads can be recognized.
  if (/^(?:SHEIN|SHIN)[A-Z0-9]{6,}$/.test(cleanBarcode)) {
    return { carrier: "shein", trackingNumber: cleanBarcode, confidence: 90 };
  }

  // SwiftX labels use an SWX-prefixed alphanumeric tracking number.
  const swiftxMatch = cleanBarcode.match(/SWX[A-Z0-9]{10,}/);
  if (swiftxMatch) {
    return { carrier: "swiftx", trackingNumber: swiftxMatch[0], confidence: 96 };
  }

  // SpeedX labels use an SPX-prefixed alphanumeric tracking number.
  const speedxMatch = cleanBarcode.match(/SPX[A-Z0-9]{10,}/);
  if (speedxMatch) {
    return { carrier: "speedx", trackingNumber: speedxMatch[0], confidence: 96 };
  }

  // Yanwen Express labels commonly use a YW-prefixed alphanumeric number.
  const yanwenMatch = cleanBarcode.match(/YW[A-Z0-9]{10,}/);
  if (yanwenMatch) {
    return { carrier: "yanwen", trackingNumber: yanwenMatch[0], confidence: 96 };
  }

  // GOFO Express labels commonly use the GFUS tracking prefix.
  const gfsMatch = cleanBarcode.match(/GFUS[A-Z0-9]{10,}/);
  if (gfsMatch) {
    return { carrier: "gofo", trackingNumber: gfsMatch[0], confidence: 94 };
  }

  return { carrier: "unknown", trackingNumber: cleanBarcode, confidence: 0 };
}

/** Validate a tracking number against the selected carrier's known format. */
export function validateTrackingNumber(carrier: CarrierType, trackingNumber: string): boolean {
  const value = trackingNumber.trim().toUpperCase().replace(/[\s-]/g, "");
  if (carrier === "ups" && /^\d{24}$/.test(value)) return true;
  if (carrier === "ups") return isValidUpsCheckDigit(value);

  const patterns: Record<CarrierType, RegExp> = {
    ups: /^1Z[A-Z0-9]{16}$/,
    fedex: /^(?:\d{12}|\d{15}|\d{20}|\d{22})$/,
    dhl: /^\d{10}$/,
    usps: /^(?:(?:92|93|94|95)\d{18,20}|[A-Z]{2}\d{9}US)$/,
    amazon: /^(?:TBA\d{10,12}|[A-Z0-9]*AMAZON[A-Z0-9]*)$/,
    shein: /^(?:SHEIN|SHIN)[A-Z0-9]{6,}$/,
    speedx: /^SPX[A-Z0-9]{10,}$/,
    swiftx: /^SWX[A-Z0-9]{10,}$/,
    yanwen: /^YW[A-Z0-9]{10,}$/,
    gofo: /^GFUS[A-Z0-9]{10,}$/,
    caribex: /^\d{5}-?2026-?CARIBEX$/,
    unknown: /^.+$/,
  };

  return patterns[carrier].test(value);
}

export const CARRIER_LABELS: Record<Exclude<CarrierType, "unknown">, string> = {
  amazon: "Amazon logistics",
  speedx: "SpeedX",
  swiftx: "SwiftX",
  yanwen: "Yanwen Express",
  gofo: "GOFO Express",
  ups: "UPS",
  shein: "SheIn",
  fedex: "FedEx",
  dhl: "DHL",
  usps: "USPS",
  caribex: "Caribex",
};
