import { NextResponse } from "next/server";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

export type InvoiceActor = {
  user: { id: string; email?: string };
  name: string;
  role: "admin" | "staff";
};

export type BillingOperation = "add_extra" | "adjust_extra" | "apply_discount" | "remove_discount" | "toggle_handling" | "review";

export type BillingChangeArgs = {
  invoiceId: string;
  actorId: string;
  operation: BillingOperation;
  extrasDelta?: number | null;
  handlingEnabled?: boolean | null;
  checkinId?: string | null;
  charges?: string | null;
  expectedTotal?: number | null;
  reviewBase?: number | null;
  reviewRate?: number | null;
  lines?: unknown[] | null;
};

export type ManualInvoiceArgs = {
  actorId: string;
  customerId: string;
  tracking: string;
  description: string;
  base: number;
  extras: number;
  enabled: boolean;
  rate: number;
  charges: string | null;
  lines: unknown[];
  approvalStatus: string;
};

export type BillingRpcRow = Record<string, unknown>;

export class InvoiceBillingError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "InvoiceBillingError";
    this.status = status;
    this.code = code;
  }
}

export function adminClient(): SupabaseClient {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new InvoiceBillingError(500, "SERVER_CONFIGURATION_ERROR", "Supabase server configuration is missing");
  return createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } });
}

export async function requireInvoiceActor(request: Request, supabase: SupabaseClient): Promise<InvoiceActor> {
  const token = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "").trim();
  if (!token) throw new InvoiceBillingError(401, "AUTHENTICATION_REQUIRED", "Authentication is required");
  const { data, error } = await supabase.auth.getUser(token);
  if (error || !data.user) throw new InvoiceBillingError(401, "INVALID_AUTHENTICATION", "Invalid authentication token");

  const [{ data: admin, error: adminError }, { data: staff, error: staffError }] = await Promise.all([
    supabase.from("administradores").select("id").eq("id", data.user.id).maybeSingle(),
    supabase.from("personal").select("id, nombre, nombre_personal").eq("id", data.user.id).maybeSingle(),
  ]);
  if (adminError || staffError) throw new InvoiceBillingError(500, "ACTOR_LOOKUP_FAILED", "Could not verify the caller's staff permissions");
  if (!admin && !staff) throw new InvoiceBillingError(403, "STAFF_ACCESS_REQUIRED", "Staff access is required");

  return {
    user: { id: data.user.id, email: data.user.email },
    name: admin ? "Admin" : staff?.nombre || staff?.nombre_personal || data.user.email || "Staff",
    role: admin ? "admin" : "staff",
  };
}

function rpcRow(data: unknown): BillingRpcRow | null {
  const value = Array.isArray(data) ? data[0] : data;
  return value && typeof value === "object" && !Array.isArray(value) ? value as BillingRpcRow : null;
}

function isMigrationError(error: { code?: string; message?: string }) {
  const code = String(error.code || "").toUpperCase();
  const message = String(error.message || "");
  return ["42P01", "42703", "42883", "PGRST202", "PGRST205"].includes(code)
    || /apply_invoice_billing_change|create_manual_invoice_v2|billing_(base|extras|calculation|lines)|handling_enabled|does not exist/i.test(message);
}

export function mapInvoiceBillingError(error: unknown): InvoiceBillingError {
  if (error instanceof InvoiceBillingError) return error;
  const rpcError = error as { code?: string; message?: string };
  const message = String(rpcError?.message || "");
  if (/INVOICE_NOT_FOUND/i.test(message)) return new InvoiceBillingError(404, "INVOICE_NOT_FOUND", "Invoice shipment not found");
  if (/INVOICE_BILLING_REVIEW_REQUIRED/i.test(message)) return new InvoiceBillingError(409, "INVOICE_BILLING_REVIEW_REQUIRED", "This invoice requires an explicit billing review before it can be changed");
  if (/INVOICE_PAYMENT_LOCKED|INVOICE_ALREADY_PAID|INVOICE_PARTIALLY_PAID/i.test(message)) return new InvoiceBillingError(409, "INVOICE_PAYMENT_LOCKED", "A paid or partially paid invoice cannot be changed");
  if (/INVOICE_CONCURRENT_CHANGE/i.test(message)) return new InvoiceBillingError(409, "INVOICE_CONCURRENT_CHANGE", "The invoice changed while it was being edited; reload it and try again");
  if (/ADMIN_ACTOR_REQUIRED/i.test(message)) return new InvoiceBillingError(403, "ADMIN_ACTOR_REQUIRED", "Only an administrator can perform this billing operation");
  if (/STAFF_CANNOT_WAIVE_HANDLING/i.test(message)) return new InvoiceBillingError(403, "STAFF_CANNOT_WAIVE_HANDLING", "Staff cannot waive the handling fee");
  if (/CUSTOMER_NOT_FOUND/i.test(message)) return new InvoiceBillingError(404, "CUSTOMER_NOT_FOUND", "Customer not found");
  if (/INVALID_BILLING_INPUT/i.test(message)) return new InvoiceBillingError(400, "INVALID_BILLING_INPUT", "The billing change is invalid");
  if (isMigrationError(rpcError)) return new InvoiceBillingError(503, "INVOICE_BILLING_MIGRATION_REQUIRED", "The invoice billing migration must be applied before this operation is available");
  return new InvoiceBillingError(500, "INVOICE_BILLING_FAILED", "Could not update invoice billing");
}

export async function applyInvoiceBillingChange(supabase: SupabaseClient, args: BillingChangeArgs): Promise<BillingRpcRow> {
  const { data, error } = await supabase.rpc("apply_invoice_billing_change", {
    p_invoice_id: args.invoiceId,
    p_actor_id: args.actorId,
    p_operation: args.operation,
    p_extras_delta: args.extrasDelta ?? null,
    p_handling_enabled: args.handlingEnabled ?? null,
    p_checkin_id: args.checkinId ?? null,
    p_charges: args.charges ?? null,
    p_expected_total: args.expectedTotal ?? null,
    p_review_base: args.reviewBase ?? null,
    p_review_rate: args.reviewRate ?? null,
    p_lines: args.lines ?? null,
  });
  if (error) throw mapInvoiceBillingError(error);
  const row = rpcRow(data);
  if (!row) throw new InvoiceBillingError(500, "INVOICE_BILLING_EMPTY_RESULT", "The invoice billing operation returned no invoice");
  return row;
}

export async function createManualInvoiceV2(supabase: SupabaseClient, args: ManualInvoiceArgs): Promise<BillingRpcRow> {
  const { data, error } = await supabase.rpc("create_manual_invoice_v2", {
    p_actor_id: args.actorId,
    p_customer_id: args.customerId,
    p_tracking: args.tracking,
    p_description: args.description,
    p_base: args.base,
    p_extras: args.extras,
    p_enabled: args.enabled,
    p_rate: args.rate,
    p_charges: args.charges,
    p_lines: args.lines,
    p_approval_status: args.approvalStatus,
  });
  if (error) throw mapInvoiceBillingError(error);
  const row = rpcRow(data);
  if (!row) throw new InvoiceBillingError(500, "MANUAL_INVOICE_EMPTY_RESULT", "The manual invoice operation returned no shipment");
  return row;
}

function numericValue(row: BillingRpcRow, keys: string[]): number | null {
  for (const key of keys) {
    const value = row[key];
    if (value !== null && value !== undefined && value !== "") {
      const number = Number(value);
      if (Number.isFinite(number)) return number;
    }
  }
  return null;
}

export function normalizeBillingResult(row: BillingRpcRow) {
  const subtotal = numericValue(row, ["subtotal", "billing_subtotal"]);
  const tax = numericValue(row, ["tax", "billing_tax"]);
  const total = numericValue(row, ["total", "billing_total"]);
  if (subtotal === null || tax === null || total === null) throw new InvoiceBillingError(500, "INVOICE_BILLING_INVALID_RESULT", "The billing operation returned incomplete saved amounts");
  const enabledValue = row.taxEnabled ?? row.tax_enabled ?? row.handling_enabled ?? row.handlingEnabled;
  const taxEnabled = typeof enabledValue === "boolean" ? enabledValue : (tax !== null && tax > 0);
  return { row, subtotal, tax, total, taxEnabled };
}

export function billingErrorResponse(error: unknown, fallback = "Invoice request failed") {
  const mapped = mapInvoiceBillingError(error);
  if (mapped.code === "INVOICE_BILLING_FAILED" && error instanceof Error && error.message && !error.message.includes("RPC")) {
    return NextResponse.json({ error: fallback, code: mapped.code }, { status: mapped.status });
  }
  return NextResponse.json({ error: mapped.message, code: mapped.code }, { status: mapped.status });
}

export function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

export function optionalExpectedTotal(value: unknown): number | null {
  if (value === undefined || value === null || value === "") return null;
  const number = Number(value);
  if (!Number.isFinite(number)) throw new InvoiceBillingError(400, "INVALID_BILLING_INPUT", "expected_total must be a finite number");
  return number;
}
