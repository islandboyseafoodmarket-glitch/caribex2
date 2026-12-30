import type { SupabaseClient } from "@supabase/supabase-js";

export type InvoiceGroupMember = {
  invoice_id: string;
  allocation: number;
  ordinal: number;
  billing_subtotal: number;
  billing_tax: number;
  billing_total: number;
  tracking: string | null;
  invoice_status: string | null;
  paid: number;
  balance: number;
};

export type InvoiceGroupSummary = {
  group_id: string;
  invoice_id: string;
  member_ids: string[];
  invoice_number: string | null;
  subtotal: number;
  tax: number;
  total: number;
  paid: number;
  balance: number;
  invoice_status: string | null;
  members?: InvoiceGroupMember[];
};

type GroupRpcPayload = {
  group_id?: unknown;
  invoice_id?: unknown;
  invoice_number?: unknown;
  subtotal?: unknown;
  tax?: unknown;
  total?: unknown;
  paid?: unknown;
  balance?: unknown;
  invoice_status?: unknown;
  group?: { id?: unknown; total_amount?: unknown } | null;
  members?: unknown;
};

export class InvoiceGroupPaymentError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, message = code, status = 500) {
    super(message);
    this.name = "InvoiceGroupPaymentError";
    this.code = code;
    this.status = status;
  }
}

function numberValue(value: unknown): number {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? Math.round(parsed * 100) / 100 : 0;
}

function rawNumberValue(value: unknown): number {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function textValue(value: unknown): string | null {
  return value == null ? null : String(value);
}

function normalizeMembers(value: unknown): InvoiceGroupMember[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((member) => {
    if (!member || typeof member !== "object") return [];
    const row = member as Record<string, unknown>;
    const invoiceId = textValue(row.invoice_id);
    if (!invoiceId) return [];
    return [{
      invoice_id: invoiceId,
      allocation: numberValue(row.allocation),
      ordinal: Math.max(1, Math.round(numberValue(row.ordinal))),
      billing_subtotal: rawNumberValue(row.billing_subtotal),
      billing_tax: rawNumberValue(row.billing_tax),
      billing_total: rawNumberValue(row.billing_total),
      tracking: textValue(row.tracking),
      invoice_status: textValue(row.invoice_status),
      paid: numberValue(row.paid),
      balance: numberValue(row.balance),
    }];
  });
}

function normalizePayload(payload: unknown, fallbackInvoiceId?: string): InvoiceGroupSummary {
  if (!payload || typeof payload !== "object") {
    throw new InvoiceGroupPaymentError("INVOICE_PAYMENT_GROUP_INVALID", "The payment group RPC returned an invalid response");
  }
  const row = payload as GroupRpcPayload;
  const members = normalizeMembers(row.members);
  const groupId = textValue(row.group_id) || textValue(row.group?.id);
  const invoiceId = textValue(row.invoice_id) || fallbackInvoiceId || members[0]?.invoice_id;
  if (!groupId || !invoiceId) {
    throw new InvoiceGroupPaymentError("INVOICE_PAYMENT_GROUP_INVALID", "The payment group RPC did not return group identifiers");
  }
  return {
    group_id: groupId,
    invoice_id: invoiceId,
    member_ids: members.map((member) => member.invoice_id),
    invoice_number: textValue(row.invoice_number),
    subtotal: numberValue(row.subtotal ?? members.reduce((sum, member) => sum + member.billing_subtotal, 0)),
    tax: numberValue(row.tax ?? members.reduce((sum, member) => sum + member.billing_tax, 0)),
    total: numberValue(row.total ?? row.group?.total_amount ?? members.reduce((sum, member) => sum + member.billing_total, 0)),
    paid: numberValue(row.paid ?? members.reduce((sum, member) => sum + member.paid, 0)),
    balance: numberValue(row.balance ?? members.reduce((sum, member) => sum + member.balance, 0)),
    invoice_status: textValue(row.invoice_status ?? members.find((member) => member.invoice_id === invoiceId)?.invoice_status),
    members,
  };
}

function mapRpcError(error: { code?: string; message?: string } | null): InvoiceGroupPaymentError {
  const raw = String(error?.message || "");
  const code = /INVOICE_PAYMENT_GROUP_NOT_FOUND/i.test(raw)
      ? "INVOICE_PAYMENT_GROUP_NOT_FOUND"
      : /INVOICE_PAYMENT_GROUP_MEMBERSHIP_LOCKED/i.test(raw)
        ? "INVOICE_PAYMENT_GROUP_MEMBERSHIP_LOCKED"
        : /INVOICE_PAYMENT_LOCKED/i.test(raw)
          ? "INVOICE_PAYMENT_LOCKED"
          : /INVOICE_BILLING_REVIEW_REQUIRED/i.test(raw)
            ? "INVOICE_BILLING_REVIEW_REQUIRED"
            : /IDEMPOTENCY_CONFLICT/i.test(raw)
              ? "IDEMPOTENCY_CONFLICT"
              : /does not exist|undefined function|relation .* does not exist/i.test(raw)
                ? "PAYMENT_LEDGER_MIGRATION_REQUIRED"
                : String(error?.code || "INVOICE_PAYMENT_GROUP_ERROR");
  const status = code === "PAYMENT_LEDGER_MIGRATION_REQUIRED" ? 503
    : code.includes("NOT_FOUND") ? 404
      : code.includes("LOCKED") || code.includes("CONFLICT") ? 409 : 500;
  return new InvoiceGroupPaymentError(code, raw || code, status);
}

export async function resolveInvoiceGroup(
  supabase: SupabaseClient,
  invoiceId: string,
): Promise<InvoiceGroupSummary | null> {
  const { data, error } = await supabase.rpc("lookup_invoice_payment_group", { p_invoice_id: invoiceId });
  if (error) {
    if (/no rows|not found/i.test(String(error.message || ""))) return null;
    throw mapRpcError(error);
  }
  if (data == null) return null;
  return normalizePayload(data, invoiceId);
}

export async function ensureInvoiceGroup(
  supabase: SupabaseClient,
  input: { invoiceId: string; memberIds: string[]; actorId: string; invoiceNumber?: string | null },
): Promise<InvoiceGroupSummary> {
  const { data, error } = await supabase.rpc("ensure_invoice_group", {
    p_invoice_id: input.invoiceId,
    p_member_ids: input.memberIds,
    p_actor_id: input.actorId,
    p_invoice_number: input.invoiceNumber ?? null,
  });
  if (error) throw mapRpcError(error);
  return normalizePayload(data, input.invoiceId);
}

export async function getInvoiceGroup(
  supabase: SupabaseClient,
  groupId: string,
): Promise<InvoiceGroupSummary> {
  const { data, error } = await supabase.rpc("get_invoice_payment_group", { p_group_id: groupId });
  if (error) throw mapRpcError(error);
  return normalizePayload(data);
}
