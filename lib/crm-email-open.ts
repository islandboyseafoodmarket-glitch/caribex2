import { createHash, randomBytes } from "node:crypto";

const TOKEN_PATTERN = /^[a-f0-9]{64}$/i;

export function createCrmEmailOpenToken(seed?: string): string {
  return seed
    ? createHash("sha256").update(`crm-open:${seed}`).digest("hex")
    : randomBytes(32).toString("hex");
}

export function hashCrmEmailOpenToken(token: string): string | null {
  if (!TOKEN_PATTERN.test(token)) return null;
  return createHash("sha256").update(token).digest("hex");
}

export function buildCrmEmailOpenPixelUrl(token: string): string {
  return `https://www.caribexlogisticsgroup.com/api/crm-email-open?token=${encodeURIComponent(token)}`;
}
