export const MAX_CUSTOMER_LOGIN_BODY_BYTES = 4_096;
export const MAX_CUSTOMER_LOGIN_EMAIL_LENGTH = 254;
export const MAX_CUSTOMER_LOGIN_BEARER_TOKEN_LENGTH = 8_192;

export const CUSTOMER_LOGIN_EVENT_TYPES = [
  "login_attempt",
  "login_failure",
  "login_success",
] as const;

export type CustomerLoginEventType = (typeof CUSTOMER_LOGIN_EVENT_TYPES)[number];

export const CUSTOMER_LOGIN_REASONS = [
  "unverified_attempt",
  "provider_failure",
  "invalid_provider_link",
  "database_failure",
  "validation_failure",
] as const;

export type CustomerLoginReason = (typeof CUSTOMER_LOGIN_REASONS)[number];

export type CustomerLoginTelemetryInput = Readonly<{
  email: string;
  eventType: CustomerLoginEventType;
  reason?: CustomerLoginReason;
}>;

const EVENT_TYPE_SET: ReadonlySet<string> = new Set(CUSTOMER_LOGIN_EVENT_TYPES);
const REASON_SET: ReadonlySet<string> = new Set(CUSTOMER_LOGIN_REASONS);
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const BODY_KEYS = new Set(["email", "eventType", "reason"]);

export function normalizeCustomerLoginEmail(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const email = value.trim().toLowerCase();
  if (email.length === 0 || email.length > MAX_CUSTOMER_LOGIN_EMAIL_LENGTH) return null;
  return EMAIL_PATTERN.test(email) ? email : null;
}

export function parseCustomerLoginTelemetryBody(value: unknown): CustomerLoginTelemetryInput | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;

  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.some((key) => !BODY_KEYS.has(key))) return null;

  const email = normalizeCustomerLoginEmail(record.email);
  if (!email) return null;

  const eventType = record.eventType === undefined ? "login_attempt" : record.eventType;
  if (typeof eventType !== "string" || !EVENT_TYPE_SET.has(eventType)) return null;

  const reason = record.reason === undefined ? "unverified_attempt" : record.reason;
  if (typeof reason !== "string" || !REASON_SET.has(reason)) return null;

  return Object.freeze({
    email,
    eventType: eventType as CustomerLoginEventType,
    reason: reason as CustomerLoginReason,
  });
}

/**
 * Read a request body with an actual stream limit. Content-Length is treated
 * only as an early rejection hint; the stream remains bounded when it is
 * absent or forged.
 */
export async function readBoundedCustomerLoginJson(
  request: Request,
  maxBytes = MAX_CUSTOMER_LOGIN_BODY_BYTES,
): Promise<unknown> {
  const contentLength = request.headers.get("content-length");
  if (contentLength !== null) {
    if (!/^\d+$/.test(contentLength.trim()) || Number(contentLength) > maxBytes) {
      throw new Error("customer login telemetry body is too large");
    }
  }

  if (!request.body) return null;

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel();
        throw new Error("customer login telemetry body is too large");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return JSON.parse(new TextDecoder().decode(bytes));
}

export type SendCustomerLoginTelemetryOptions = Readonly<{
  accessToken?: string | null;
}>;

/**
 * Client-side telemetry is deliberately best-effort. The access token, when
 * available, is sent only as an Authorization header and never serialized in
 * the JSON body.
 */
export async function sendCustomerLoginTelemetry(
  input: CustomerLoginTelemetryInput,
  options: SendCustomerLoginTelemetryOptions = {},
): Promise<void> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  const accessToken = typeof options.accessToken === "string" ? options.accessToken.trim() : "";
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;

  try {
    await fetch("/api/customer-login-events", {
      method: "POST",
      headers,
      body: JSON.stringify({
        email: input.email,
        eventType: input.eventType,
        ...(input.reason === undefined ? {} : { reason: input.reason }),
      }),
      keepalive: true,
    });
  } catch {
    // Telemetry transport must never block sign-in or expose provider details.
  }
}
