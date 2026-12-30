import { NextResponse } from "next/server";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import {
  centsToAmount,
  optionalText,
  parseAmountCents,
  parsePaymentDate,
  parsePaymentMethod,
  parseUuid,
  PaymentInputError,
  type PaymentLedgerEntry,
  type PaymentSummary,
} from "@/lib/payment-ledger";
import { applyShipmentVisibility } from "@/lib/shipment-visibility";
import { InvoiceDisplayError, loadInvoiceDisplayGroup } from "@/lib/invoice-display-server";
import { ensureInvoiceGroup } from "@/lib/invoice-group-payments-server";

export const dynamic = "force-dynamic";

const MIGRATION_REQUIRED_CODE = "PAYMENT_LEDGER_MIGRATION_REQUIRED";

type PaymentActor = { id: string; email?: string | null; role: "admin" | "staff" };
type SupabaseError = { code?: string; message?: string; details?: string; hint?: string };

class HttpError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
    this.name = "HttpError";
  }
}

function adminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Supabase server environment variables are missing");
  return createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } });
}

async function requirePaymentActor(request: Request, supabase: SupabaseClient): Promise<PaymentActor> {
  const authorization = request.headers.get("authorization") || "";
  if (!/^Bearer\s+/i.test(authorization)) throw new HttpError(401, "AUTHENTICATION_REQUIRED", "Authentication is required");
  const token = authorization.replace(/^Bearer\s+/i, "").trim();
  if (!token) throw new HttpError(401, "AUTHENTICATION_REQUIRED", "Authentication is required");
  const { data: authData, error: authError } = await supabase.auth.getUser(token);
  if (authError || !authData.user) throw new HttpError(401, "INVALID_AUTHENTICATION", "Invalid authentication token");

  const [{ data: admin, error: adminError }, { data: staff, error: staffError }] = await Promise.all([
    supabase.from("administradores").select("id").eq("id", authData.user.id).maybeSingle(),
    supabase.from("personal").select("id").eq("id", authData.user.id).maybeSingle(),
  ]);
  if (adminError) throw adminError;
  if (staffError) throw staffError;
  if (!admin && !staff) throw new HttpError(403, "STAFF_ACCESS_REQUIRED", "Admin or Staff access is required");
  return { id: authData.user.id, email: authData.user.email, role: admin ? "admin" : "staff" };
}

function isMissingLedger(error: SupabaseError | null | undefined) {
  if (!error) return false;
  const code = String(error.code || "").toUpperCase();
  const message = String(error.message || "").toLowerCase();
  return code === "42P01" || code === "42883" || code === "PGRST202" || code === "PGRST205"
    || message.includes("invoice_payment_entries")
    || message.includes("invoice_payment_balances")
    || message.includes("record_invoice_payment")
    || message.includes("reverse_invoice_payment")
    || message.includes("does not exist");
}

function ledgerMissing(): HttpError {
  return new HttpError(503, MIGRATION_REQUIRED_CODE, "The payment ledger migration is required before payment operations are available");
}

function errorCode(error: SupabaseError) {
  const message = String(error.message || "");
  if (/IDEMPOTENCY_CONFLICT/i.test(message)) return [409, "IDEMPOTENCY_CONFLICT"] as const;
  if (/EXCEEDS_OUTSTANDING_BALANCE/i.test(message)) return [409, "PAYMENT_EXCEEDS_OUTSTANDING_BALANCE"] as const;
  if (/PAYMENT_ALREADY_REVERSED/i.test(message)) return [409, "PAYMENT_ALREADY_REVERSED"] as const;
  if (/ORIGINAL_PAYMENT_NOT_FOUND/i.test(message)) return [404, "ORIGINAL_PAYMENT_NOT_FOUND"] as const;
  if (/INVOICE_NOT_FOUND/i.test(message)) return [404, "INVOICE_NOT_FOUND"] as const;
  if (/INVOICE_TOTAL_REQUIRED/i.test(message)) return [409, "INVOICE_TOTAL_REQUIRED"] as const;
  if (/ADMIN_ACTOR_REQUIRED|INVOICE_PAYMENT_ACTOR_REQUIRED/i.test(message)) return [403, "PAYMENT_ACTOR_REQUIRED"] as const;
  if (/IDEMPOTENCY_KEY_REQUIRED/i.test(message)) return [400, "IDEMPOTENCY_KEY_REQUIRED"] as const;
  if (/INVALID_PAYMENT_METHOD/i.test(message)) return [400, "INVALID_PAYMENT_METHOD"] as const;
  if (/INVALID_PAYMENT_AMOUNT/i.test(message)) return [400, "INVALID_PAYMENT_AMOUNT"] as const;
  if (/PAYMENT_DATE_REQUIRED/i.test(message)) return [400, "PAYMENT_DATE_REQUIRED"] as const;
  if (/INVOICE_PAYMENT_GROUP_NOT_FOUND/i.test(message)) return [404, "INVOICE_PAYMENT_GROUP_NOT_FOUND"] as const;
  if (/INVOICE_PAYMENT_GROUP_MEMBERSHIP_LOCKED/i.test(message)) return [409, "INVOICE_PAYMENT_GROUP_MEMBERSHIP_LOCKED"] as const;
  if (/INVOICE_PAYMENT_GROUP_REQUIRED/i.test(message)) return [409, "INVOICE_PAYMENT_GROUP_REQUIRED"] as const;
  if (/INVOICE_PAYMENT_GROUP_ERROR/i.test(message)) return [500, "INVOICE_PAYMENT_GROUP_ERROR"] as const;
  if (/PAYMENT_ID_REQUIRED/i.test(message)) return [400, "PAYMENT_ID_REQUIRED"] as const;
  if (/REVERSAL_REASON_REQUIRED/i.test(message)) return [400, "REVERSAL_REASON_REQUIRED"] as const;
  return [500, "PAYMENT_LEDGER_ERROR"] as const;
}

function errorResponse(error: unknown) {
  if (error instanceof InvoiceDisplayError) {
    return NextResponse.json({ error: error.message, code: error.code }, { status: error.status });
  }
  if (error instanceof HttpError) {
    return NextResponse.json({ error: error.message, code: error.code }, { status: error.status });
  }
  if (error instanceof PaymentInputError) {
    return NextResponse.json({ error: error.message, code: "INVALID_REQUEST" }, { status: 400 });
  }
  const candidate = (error || {}) as SupabaseError;
  if (isMissingLedger(candidate)) {
    const missing = ledgerMissing();
    return NextResponse.json({ error: missing.message, code: missing.code }, { status: missing.status });
  }
  const [status, code] = errorCode(candidate);
  const message = status === 500 ? "Payment ledger request failed" : String(candidate.message || code);
  return NextResponse.json({ error: message, code }, { status });
}

function numberValue(value: unknown): number {
  const parsed = typeof value === "number" ? value : Number(value || 0);
  return Number.isFinite(parsed) ? Math.round(parsed * 100) / 100 : 0;
}

function nullableNumber(value: unknown): number | null {
  return value == null ? null : numberValue(value);
}

function normalizeEntry(row: Record<string, unknown>): PaymentLedgerEntry {
  return {
    id: String(row.entry_id || row.id),
    invoice_id: String(row.invoice_id),
    entry_type: String(row.entry_type) as PaymentLedgerEntry["entry_type"],
    amount: numberValue(row.amount),
    method: (row.method as PaymentLedgerEntry["method"]) || null,
    reference: (row.reference as string | null) || null,
    notes: (row.notes as string | null) || null,
    payment_date: row.payment_date == null ? null : String(row.payment_date),
    created_by: (row.created_by as string | null) || null,
    created_at: String(row.created_at),
    original_payment_id: (row.original_payment_id as string | null) || null,
    idempotency_key: String(row.idempotency_key),
    is_legacy: Boolean(row.is_legacy),
    payment_group_id: (row.payment_group_id as string | null) || null,
    group_payment_operation_id: (row.group_payment_operation_id as string | null) || null,
  };
}

function normalizeSummary(row: Record<string, unknown>, invoice?: Record<string, unknown>): PaymentSummary & Record<string, unknown> {
  return {
    invoice_id: String(row.invoice_id || invoice?.id),
    billing_total: nullableNumber(row.billing_total ?? invoice?.billing_total),
    paid: numberValue(row.paid),
    balance: numberValue(row.balance),
    invoice_status: (row.invoice_status ?? invoice?.invoice_status ?? null) as string | null,
    group_id: row.group_id == null ? null : String(row.group_id),
    member_ids: Array.isArray(row.member_ids) ? row.member_ids.map(String) : [String(row.invoice_id || invoice?.id)],
    tracking: invoice?.tracking ?? null,
    payment_method: invoice?.payment_method ?? null,
    payment_reference: invoice?.payment_reference ?? null,
    payment_date: invoice?.payment_date ?? null,
    payment_notes: invoice?.payment_notes ?? null,
  };
}

async function getSummaries(supabase: SupabaseClient, invoiceIds: string[]) {
  const { data: invoices, error: invoiceError } = await supabase
    .from("paquetes_registro")
    .select("id, tracking, billing_total, invoice_status, payment_method, payment_reference, payment_date, payment_notes")
    .in("id", invoiceIds);
  if (invoiceError) throw invoiceError;
  const invoiceById = new Map((invoices || []).map((invoice) => [String(invoice.id), invoice as Record<string, unknown>]));
  const missing = invoiceIds.find((id) => !invoiceById.has(id));
  if (missing) throw new HttpError(404, "INVOICE_NOT_FOUND", "Invoice not found");
  const summaries = await Promise.all(invoiceIds.map(async (id) => {
    const invoice = invoiceById.get(id)!;
    const display = await loadInvoiceDisplayGroup(supabase, id);
    const summary = normalizeSummary({
      invoice_id: id,
      billing_total: display.summary.total,
      paid: display.summary.paid,
      balance: display.summary.balance,
      invoice_status: display.summary.invoice_status,
      group_id: display.summary.group_id,
      member_ids: display.summary.member_ids,
    }, { ...invoice, tracking: display.anchor.tracking });
    summary.group = display.summary.group_id ? {
      group: { id: display.summary.group_id, total_amount: display.summary.total },
      members: display.summary.member_ids.map((memberId) => ({ invoice_id: memberId })),
    } : null;
    return [id, summary] as const;
  }));
  return Object.fromEntries(summaries) as Record<string, PaymentSummary & Record<string, unknown>>;
}

async function assertLedgerReady(supabase: SupabaseClient) {
  // Probe the view even for an empty/invalid-looking request so the UI can
  // reliably distinguish an uninstalled migration from ordinary bad input.
  const { error } = await supabase.from("invoice_payment_balances").select("invoice_id").limit(1);
  if (error && isMissingLedger(error)) throw ledgerMissing();
  if (error) throw error;
}

async function addReportCustomerDetails(supabase: SupabaseClient, entries: Record<string, unknown>[]) {
  const invoiceIds = Array.from(new Set(entries.map((entry) => String(entry.invoice_id))));
  const invoices = new Map<string, { invoiceNumber: string | null; customerId: string | null }>();
  // Bound lookups to avoid oversized URLs and PostgREST row-limit truncation.
  const batchSize = 200;
  for (let offset = 0; offset < invoiceIds.length; offset += batchSize) {
    const batch = invoiceIds.slice(offset, offset + batchSize);
    const { data, error } = await applyShipmentVisibility(supabase
      .from("paquetes_registro")
      .select("id, invoice_number, numero_cliente_id")
      .in("id", batch))
      .limit(batch.length);
    if (error) throw error;
    for (const invoice of data || []) {
      invoices.set(String(invoice.id), {
        invoiceNumber: invoice.invoice_number == null ? null : String(invoice.invoice_number),
        customerId: invoice.numero_cliente_id == null ? null : String(invoice.numero_cliente_id),
      });
    }
  }
  const customerIds = Array.from(new Set(Array.from(invoices.values()).flatMap((invoice) => invoice.customerId ? [invoice.customerId] : [])));
  const customers = new Map<string, { name: string | null; accountNumber: string | null }>();
  for (let offset = 0; offset < customerIds.length; offset += batchSize) {
    const batch = customerIds.slice(offset, offset + batchSize);
    const { data, error } = await supabase
      .from("numero_cliente")
      .select("id, nombre, numero_cliente")
      .in("id", batch)
      .limit(batch.length);
    if (error) throw error;
    for (const customer of data || []) {
      customers.set(String(customer.id), {
        name: String(customer.nombre ?? "").trim() || null,
        accountNumber: customer.numero_cliente == null ? null : String(customer.numero_cliente),
      });
    }
  }
  return entries.map((entry) => {
    const invoice = invoices.get(String(entry.invoice_id));
    const customer = invoice?.customerId ? customers.get(invoice.customerId) : undefined;
    return {
      ...normalizeEntry(entry),
      invoice_number: invoice?.invoiceNumber ?? null,
      customer_name: customer?.name ?? null,
      customer_number: customer?.accountNumber ?? null,
    };
  });
}

function groupedPaymentResponse(result: Record<string, unknown>, requestedInvoiceId?: string) {
  const rawEntries = Array.isArray(result.entries) ? result.entries.filter((entry): entry is Record<string, unknown> => Boolean(entry && typeof entry === "object")) : [];
  const selectedEntry = rawEntries.find((entry) => String(entry.invoice_id || "") === requestedInvoiceId) || rawEntries[0];
  const group = result.group && typeof result.group === "object" ? result.group as Record<string, unknown> : {};
  const members = Array.isArray(result.members) ? result.members : [];
  const selectedMember = members.find((member) => member && typeof member === "object" && String((member as Record<string, unknown>).invoice_id || "") === requestedInvoiceId) as Record<string, unknown> | undefined;
  const invoiceId = requestedInvoiceId || String(selectedEntry?.invoice_id || selectedMember?.invoice_id || "");
  return {
    ok: true,
    replayed: Boolean(result.replayed),
    entry: selectedEntry ? normalizeEntry(selectedEntry) : null,
    invoice: {
      invoice_id: invoiceId,
      billing_total: nullableNumber(group.total_amount ?? result.total),
      paid: numberValue(result.paid ?? selectedMember?.paid),
      balance: numberValue(result.balance ?? selectedMember?.balance),
      invoice_status: selectedMember?.invoice_status == null ? null : String(selectedMember.invoice_status),
    },
    group: result,
  };
}

export async function GET(request: Request) {
  try {
    const supabase = adminClient();
    const actor = await requirePaymentActor(request, supabase);
    await assertLedgerReady(supabase);
    const url = new URL(request.url);
    if (url.searchParams.get("scope")?.trim().toLowerCase() === "all") {
      if (actor.role !== "admin") throw new HttpError(403, "ADMIN_ACCESS_REQUIRED", "Administrator access is required for the global payment report");
      const fromDate = url.searchParams.get("from")?.trim() || "";
      const toDate = url.searchParams.get("to")?.trim() || "";
      const status = url.searchParams.get("status")?.trim().toUpperCase() || "ALL";
      for (const [value, field, code] of [[fromDate, "from", "INVALID_FROM_DATE"], [toDate, "to", "INVALID_TO_DATE"]]) {
        if (!value) continue;
        try { parsePaymentDate(value, field, false); }
        catch { throw new HttpError(400, code, `${field} must be a valid ISO date (YYYY-MM-DD)`); }
      }
      if (fromDate && toDate && fromDate > toDate) throw new HttpError(400, "INVALID_DATE_RANGE", "from must be on or before to");
      if (!["ALL", "PAYMENT", "REVERSAL"].includes(status)) throw new HttpError(400, "INVALID_PAYMENT_STATUS", "status must be ALL, PAYMENT, or REVERSAL");
      let entriesQuery = supabase
        .from("invoice_payment_entries")
        .select("id, invoice_id, entry_type, amount, method, reference, notes, payment_date, created_by, created_at, original_payment_id, idempotency_key, is_legacy")
        .order("created_at", { ascending: true })
        .order("id", { ascending: true });
      if (fromDate) entriesQuery = entriesQuery.gte("payment_date", fromDate);
      if (toDate) entriesQuery = entriesQuery.lte("payment_date", toDate);
      if (status !== "ALL") entriesQuery = entriesQuery.eq("entry_type", status);
      const { data: entries, error: entriesError } = await entriesQuery;
      if (entriesError) throw entriesError;
      return NextResponse.json({ entries: await addReportCustomerDetails(supabase, entries || []) });
    }
    const invoiceIdValue = url.searchParams.get("invoice_id")?.trim() || "";
    const invoiceIdsValue = url.searchParams.get("invoice_ids")?.trim() || "";
    if (invoiceIdValue && invoiceIdsValue) {
      throw new HttpError(400, "AMBIGUOUS_INVOICE_QUERY", "Use invoice_id or invoice_ids, not both");
    }
    if (invoiceIdValue) {
      const invoiceId = parseUuid(invoiceIdValue, "invoice_id");
      const summaries = await getSummaries(supabase, [invoiceId]);
      const summary = summaries[invoiceId];
      const historyIds = summary.member_ids?.length ? summary.member_ids : [invoiceId];
      const { data: entries, error } = await supabase
        .from("invoice_payment_entries")
        .select("id, invoice_id, entry_type, amount, method, reference, notes, payment_date, created_by, created_at, original_payment_id, idempotency_key, is_legacy, payment_group_id, group_payment_operation_id")
        .in("invoice_id", historyIds)
        .order("created_at", { ascending: true })
        .order("id", { ascending: true });
      if (error) throw error;
      return NextResponse.json({ invoice: summary, entries: (entries || []).map((entry) => normalizeEntry(entry as Record<string, unknown>)) });
    }

    const rawIds = invoiceIdsValue.split(",").map((id) => id.trim()).filter(Boolean);
    if (rawIds.length === 0) throw new HttpError(400, "INVOICE_IDS_REQUIRED", "invoice_id or invoice_ids is required");
    const invoiceIds = Array.from(new Set(rawIds));
    if (invoiceIds.length > 200) throw new HttpError(400, "TOO_MANY_INVOICES", "invoice_ids is limited to 200 invoices");
    invoiceIds.forEach((id) => parseUuid(id, "invoice_ids"));
    return NextResponse.json({ summaries: await getSummaries(supabase, invoiceIds) });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const supabase = adminClient();
    const actor = await requirePaymentActor(request, supabase);
    await assertLedgerReady(supabase);
    let body: Record<string, unknown>;
    try {
      body = await request.json();
    } catch {
      throw new HttpError(400, "INVALID_JSON", "Request body must be valid JSON");
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw new HttpError(400, "INVALID_REQUEST", "Request body must be an object");
    }

    const action = body.action == null ? "payment" : String(body.action).trim().toLowerCase();
    const idempotencyKey = parseUuid(body.idempotency_key, "idempotency_key");
    let rpcData: unknown;
    if (action === "group_payment") {
      const groupId = parseUuid(body.group_id, "group_id");
      const amountCents = parseAmountCents(body.amount);
      const method = parsePaymentMethod(body.method);
      const reference = optionalText(body.reference, "reference", 500);
      const notes = optionalText(body.notes, "notes", 2000);
      const paymentDate = parsePaymentDate(body.payment_date, "payment_date", false);
      const customerInvoiceNote = optionalText(body.customer_invoice_note, "customer_invoice_note", 2000);
      const { data, error } = await supabase.rpc("record_invoice_group_payment", {
        p_group_id: groupId,
        p_amount: centsToAmount(amountCents).toFixed(2),
        p_method: method,
        p_reference: reference,
        p_notes: notes,
        p_payment_date: paymentDate,
        p_idempotency_key: idempotencyKey,
        p_actor: actor.id,
        p_customer_invoice_note: customerInvoiceNote,
      });
      if (error) throw error;
      const result = (Array.isArray(data) ? data[0] : data) as Record<string, unknown> | null;
      if (!result || typeof result !== "object") throw new Error("Grouped payment RPC returned no response");
      return NextResponse.json(groupedPaymentResponse(result, typeof body.invoice_id === "string" ? body.invoice_id : undefined), { status: result.replayed ? 200 : 201 });
    } else if (action === "group_reverse") {
      const groupId = parseUuid(body.group_id, "group_id");
      const paymentId = parseUuid(body.payment_id, "payment_id");
      const reason = optionalText(body.reason, "reason", 2000);
      if (!reason) throw new PaymentInputError("reason is required for a reversal");
      const paymentDate = parsePaymentDate(body.payment_date, "payment_date", true);
      const { data, error } = await supabase.rpc("reverse_invoice_group_payment", {
        p_group_id: groupId,
        p_payment_id: paymentId,
        p_reason: reason,
        p_idempotency_key: idempotencyKey,
        p_actor: actor.id,
        p_payment_date: paymentDate,
      });
      if (error) throw error;
      const result = (Array.isArray(data) ? data[0] : data) as Record<string, unknown> | null;
      if (!result || typeof result !== "object") throw new Error("Grouped reversal RPC returned no response");
      return NextResponse.json(groupedPaymentResponse(result, typeof body.invoice_id === "string" ? body.invoice_id : undefined), { status: result.replayed ? 200 : 201 });
    } else if (action === "reverse") {
      const paymentId = parseUuid(body.payment_id, "payment_id");
      const reason = optionalText(body.reason, "reason", 2000);
      if (!reason) throw new PaymentInputError("reason is required for a reversal");
      const paymentDate = parsePaymentDate(body.payment_date, "payment_date", true);
      const { data, error } = await supabase.rpc("reverse_invoice_payment", {
        p_payment_id: paymentId,
        p_reason: reason,
        p_idempotency_key: idempotencyKey,
        p_actor: actor.id,
        p_payment_date: paymentDate,
      });
      if (error) throw error;
      rpcData = Array.isArray(data) ? data[0] : data;
    } else {
      if (action !== "payment") throw new HttpError(400, "INVALID_ACTION", "action must be payment, reverse, group_payment, or group_reverse");
      const invoiceId = parseUuid(body.invoice_id, "invoice_id");
      const amountCents = parseAmountCents(body.amount);
      const method = parsePaymentMethod(body.method);
      const reference = optionalText(body.reference, "reference", 500);
      const notes = optionalText(body.notes, "notes", 2000);
      const paymentDate = parsePaymentDate(body.payment_date, "payment_date", false);
      const customerInvoiceNote = optionalText(body.customer_invoice_note, "customer_invoice_note", 2000);
      const display = await loadInvoiceDisplayGroup(supabase, invoiceId);
      if (display.summary.group_id || display.summary.member_ids.length > 1) {
        let groupId = display.summary.group_id;
        if (!groupId) {
          const ensured = await ensureInvoiceGroup(supabase, {
            invoiceId,
            memberIds: display.summary.member_ids,
            actorId: actor.id,
            invoiceNumber: display.summary.invoice_number,
          });
          groupId = ensured.group_id;
        }
        const { data: groupedData, error: groupedError } = await supabase.rpc("record_invoice_group_payment", {
          p_group_id: groupId,
          p_amount: centsToAmount(amountCents).toFixed(2),
          p_method: method,
          p_reference: reference,
          p_notes: notes,
          p_payment_date: paymentDate,
          p_idempotency_key: idempotencyKey,
          p_actor: actor.id,
          p_customer_invoice_note: customerInvoiceNote,
        });
        if (groupedError) throw groupedError;
        const groupedResult = (Array.isArray(groupedData) ? groupedData[0] : groupedData) as Record<string, unknown> | null;
        if (!groupedResult || typeof groupedResult !== "object") throw new Error("Grouped payment RPC returned no response");
        return NextResponse.json(groupedPaymentResponse(groupedResult, invoiceId), { status: groupedResult.replayed ? 200 : 201 });
      }
      const { data, error } = await supabase.rpc("record_invoice_payment", {
        p_invoice_id: invoiceId,
        p_amount: centsToAmount(amountCents).toFixed(2),
        p_method: method,
        p_reference: reference,
        p_notes: notes,
        p_payment_date: paymentDate,
        p_idempotency_key: idempotencyKey,
        p_actor: actor.id,
        p_customer_invoice_note: customerInvoiceNote,
      });
      if (error) throw error;
      rpcData = Array.isArray(data) ? data[0] : data;
    }

    if (!rpcData || typeof rpcData !== "object") throw new Error("Payment RPC returned no entry");
    const row = rpcData as Record<string, unknown>;
    const entry = normalizeEntry(row);
    return NextResponse.json({
      ok: true,
      replayed: Boolean(row.replayed),
      entry,
      invoice: {
        invoice_id: String(row.invoice_id),
        billing_total: nullableNumber(row.billing_total),
        paid: numberValue(row.paid),
        balance: numberValue(row.balance),
        invoice_status: row.invoice_status == null ? null : String(row.invoice_status),
      },
    }, { status: row.replayed ? 200 : 201 });
  } catch (error) {
    return errorResponse(error);
  }
}

// Explicitly no PUT/PATCH/DELETE handlers: ledger entries cannot be edited or deleted.
