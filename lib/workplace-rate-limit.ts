import { createHmac } from "crypto";
import { isIP } from "net";
import { createAdminClient, jsonResponse, rateLimitResponse } from "./scanner-api";
import { secureLog } from "./secure-logger";

export const WORKPLACE_RATE_LIMIT_VERSION = "1.0.1";
export const WORKPLACE_RATE_WINDOW_MS = 15 * 60 * 1000;
export type WorkplaceAction = "password_reset" | "password_change" | "support";
export type WorkplaceLimit = Readonly<{ key: string; limit: number; windowMs: number }>;
export type WorkplaceDecision = Readonly<{ allowed: boolean; retryAfterSeconds: number }>;
export type WorkplaceRateStore = { consume(limits: readonly WorkplaceLimit[]): Promise<WorkplaceDecision> };
export type WorkplaceSubject = Readonly<{ request: Request; userId?: string; email?: string }>;

type RpcResult = { data: unknown; error: unknown };
type RateRpcClient = {
  rpc(name: string, args: { p_limits: readonly WorkplaceLimit[] }): {
    abortSignal(signal: AbortSignal): PromiseLike<RpcResult>;
  };
};

/** Only gateway-generated headers on an actual Vercel deployment are trusted.
 * Other hosting environments must provide a reviewed gateway adapter, not a
 * caller-controlled forwarding header or one shared "unknown" bucket.
 */
export function trustedWorkplaceIp(request: Request, environment: NodeJS.ProcessEnv = process.env): string | null {
  if (environment.VERCEL !== "1") return null;
  const raw = request.headers.get("x-vercel-forwarded-for") ?? request.headers.get("x-forwarded-for");
  if (!raw || raw.length > 64 || raw.includes(",")) return null;
  const ip = raw.trim();
  return canonicalWorkplaceIp(ip);
}

function canonicalWorkplaceIp(ip: string): string | null {
  const version = isIP(ip);
  if (version === 4) return ip;
  if (version === 6) {
    try { return new URL(`http://[${ip}]/`).hostname.slice(1, -1).toLowerCase(); }
    catch { return null; }
  }
  return null;
}

function identityKey(secret: string, action: WorkplaceAction, kind: "user" | "email" | "ip", value: string): string {
  if (secret.length < 32) throw new Error("Rate-limit key configuration unavailable");
  // Domain separation lets the existing high-entropy server credential serve as
  // an HMAC key without persisting emails, addresses, bearer tokens, or the key.
  const digest = createHmac("sha256", secret).update(`workplace-rate-limit:v1:${action}:${kind}:`).update(value).digest("hex");
  return `workplace:v1:${action}:${kind}:${digest}`;
}

export function workplaceLimits(
  action: WorkplaceAction,
  subject: WorkplaceSubject,
  secret: string,
  trustedIp: string | null,
): readonly WorkplaceLimit[] {
  const bucket = (kind: "user" | "email" | "ip", value: string, limit: number): WorkplaceLimit => ({
    key: identityKey(secret, action, kind, value), limit, windowMs: WORKPLACE_RATE_WINDOW_MS,
  });
  if (action === "password_change") {
    if (!subject.userId || subject.userId.length > 256) throw new Error("Verified identity required");
    return [bucket("user", subject.userId, 5)];
  }
  if (action === "support" && subject.userId) {
    if (subject.userId.length > 256) throw new Error("Verified identity required");
    return [bucket("user", subject.userId, 5)];
  }
  const ip = trustedIp ? canonicalWorkplaceIp(trustedIp) : null;
  if (!ip) throw new Error("Trusted client address unavailable");
  if (action === "support") return [bucket("ip", ip, 10)];
  if (action === "password_reset") {
    const email = subject.email?.trim().toLowerCase();
    if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error("Valid email required");
    return [bucket("email", email, 3), bucket("ip", ip, 50)];
  }
  throw new Error("Unsupported rate-limit action");
}

/** One server-only RPC transaction checks and consumes all gates atomically. */
export function createSupabaseWorkplaceRateStore(client: RateRpcClient = createAdminClient()): WorkplaceRateStore {
  return {
    async consume(limits) {
      const { data, error } = await client.rpc("consume_workplace_rate_limits", { p_limits: limits })
        .abortSignal(AbortSignal.timeout(5000));
      if (error || !Array.isArray(data) || data.length !== 1) throw new Error("Rate-limit store unavailable");
      const row = data[0] as Record<string, unknown> | null;
      if (!row || typeof row.allowed !== "boolean" || !Number.isInteger(row.retry_after_seconds)) {
        throw new Error("Invalid rate-limit decision");
      }
      const retry = row.retry_after_seconds as number;
      if ((row.allowed && retry !== 0) || (!row.allowed && (retry < 1 || retry > 900))) {
        throw new Error("Invalid rate-limit decision");
      }
      return { allowed: row.allowed, retryAfterSeconds: retry };
    },
  };
}

/** No process-local fallback: outages fail closed only for limited actions.
 * Authenticated logout never calls this helper or initializes its RPC client.
 * Optional dependencies are for executable tests; routes use server defaults.
 */
export async function enforceWorkplaceRateLimit(
  action: WorkplaceAction,
  subject: WorkplaceSubject,
  options: { store?: WorkplaceRateStore; secret?: string; environment?: NodeJS.ProcessEnv } = {},
): Promise<Response | null> {
  const environment = options.environment ?? process.env;
  const secret = options.secret ?? environment.SUPABASE_SERVICE_ROLE_KEY ?? "";
  let limits: readonly WorkplaceLimit[];
  try {
    limits = workplaceLimits(action, subject, secret, trustedWorkplaceIp(subject.request, environment));
  } catch {
    secureLog("auth_request_completed", { status: 503, reason: "configuration_missing" });
    return unavailableResponse();
  }
  try {
    const decision = await (options.store ?? createSupabaseWorkplaceRateStore()).consume(limits);
    return decision.allowed ? null : rateLimitResponse(decision.retryAfterSeconds);
  } catch {
    secureLog("auth_request_completed", { status: 503, reason: "database_failure" });
    return unavailableResponse();
  }
}

function unavailableResponse(): Response {
  return jsonResponse({ error: "Service temporarily unavailable. Please try again later." }, {
    status: 503, headers: { "Retry-After": "30" },
  });
}

export async function readWorkplaceJson(request: Request): Promise<unknown> {
  const maxBytes = 8192;
  const length = request.headers.get("content-length");
  if (length !== null && (!/^\d+$/.test(length.trim()) || Number(length) > maxBytes)) throw new Error("Invalid request body");
  if (!request.body) throw new Error("Invalid request body");
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) { await reader.cancel(); throw new Error("Invalid request body"); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return JSON.parse(new TextDecoder().decode(bytes));
}
