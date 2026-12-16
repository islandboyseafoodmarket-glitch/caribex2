import { createHash, randomBytes } from "node:crypto";

const TOKEN_PATTERN = /^[a-f0-9]{64}$/i;

export function createInvoiceEmailOpenToken(): string {
  return randomBytes(32).toString("hex");
}

export function hashInvoiceEmailOpenToken(token: string): string | null {
  if (!TOKEN_PATTERN.test(token)) return null;
  return createHash("sha256").update(token).digest("hex");
}

export function buildInvoiceEmailOpenPixelUrl(token: string): string {
  return `https://www.caribexlogisticsgroup.com/api/invoice-email-open?token=${encodeURIComponent(token)}`;
}
