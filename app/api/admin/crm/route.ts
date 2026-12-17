import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { buildCrmCustomerEmailHtml, validateCrmMessageBody, validateCrmMessageSubject } from "@/lib/crm-email";
import { buildCrmEmailOpenPixelUrl, createCrmEmailOpenToken, hashCrmEmailOpenToken } from "@/lib/crm-email-open";

export const dynamic = "force-dynamic";

const RESEND_API_KEY = process.env.RESEND_API_KEY;
const RESEND_FROM = "info@caribexlogisticsgroup.com";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CRM_MESSAGE_TEMPLATES = ["CUSTOM", "THANK_YOU_PAYMENT", "UNPAID_INVOICE", "BOXES_READY"] as const;
const CRM_MESSAGE_LANGUAGES = ["EN", "ES"] as const;
const FOLLOWUP_STATUSES = ["OPEN", "IN_PROGRESS", "COMPLETED", "CANCELLED"] as const;
const FOLLOWUP_PRIORITIES = ["LOW", "NORMAL", "HIGH"] as const;
type FollowUpStatus = (typeof FOLLOWUP_STATUSES)[number];
type FollowUpPriority = (typeof FOLLOWUP_PRIORITIES)[number];

class CrmRouteError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

function adminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Supabase server environment variables are missing");
  return createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } });
}

async function requireCrmActor(request: Request, supabase: ReturnType<typeof adminClient>) {
  const token = request.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1]?.trim();
  if (!token) throw new CrmRouteError("Authentication is required", 401);
  const { data, error } = await supabase.auth.getUser(token);
  if (error || !data.user) throw new CrmRouteError("Invalid authentication token", 401);
  const { data: admin, error: adminError } = await supabase
    .from("administradores")
    .select("id")
    .eq("id", data.user.id)
    .maybeSingle();
  if (adminError) throw adminError;
  if (admin) return { user: data.user, name: "Admin", role: "admin" as const };

  const { data: staff, error: staffError } = await supabase
    .from("personal")
    .select("id, nombre, permissions")
    .eq("id", data.user.id)
    .maybeSingle();
  if (staffError) throw staffError;
  if (!staff) throw new CrmRouteError("CRM access is required", 403);
  const permissions = staff.permissions as { crm?: boolean } | null;
  if (permissions?.crm === false) throw new CrmRouteError("CRM access is disabled for this staff account", 403);
  // Match the shared staff-action-log convention and avoid trusting user-editable
  // profile metadata as the actor's audit identity. The verified user ID/email
  // remain attached to each CRM record.
  return { user: data.user, name: staff.nombre || "Staff", role: "staff" as const };
}

function errorResponse(error: unknown) {
  const message = error instanceof Error ? error.message : String((error as { message?: unknown })?.message || "CRM request failed");
  const code = typeof error === "object" && error !== null && "code" in error ? String((error as { code?: unknown }).code || "") : "";
  if (error instanceof CrmRouteError) return NextResponse.json({ error: message }, { status: error.status });
  if (/CUSTOMER_NOT_FOUND|CRM_FOLLOWUP_NOT_FOUND|CRM_NOTE_NOT_FOUND/.test(message)) return NextResponse.json({ error: "Customer, note, or follow-up task was not found" }, { status: 404 });
  if (/CUSTOMER_EMAIL_ALREADY_IN_USE/.test(message)) return NextResponse.json({ error: "That email address is already used by another customer" }, { status: 409 });
  if (/ADMIN_ACTOR_REQUIRED|SERVICE_ROLE_REQUIRED/.test(message)) return NextResponse.json({ error: "Only an administrator can archive CRM notes" }, { status: 403 });
  if (/CRM_HISTORY|INVALID_CRM_NOTE|CRM_NOTE_ARCHIVE/.test(message) || code === "42501" || code === "22023") return NextResponse.json({ error: message }, { status: 400 });
  if (/CRM_ACTOR_REQUIRED/.test(message)) return NextResponse.json({ error: "CRM access is required" }, { status: 403 });
  if (/INVALID_|REQUIRED|must be/i.test(message)) return NextResponse.json({ error: message }, { status: 400 });
  console.error("Admin CRM API error:", message);
  return NextResponse.json({ error: "CRM request could not be completed" }, { status: 500 });
}

async function readJson(request: Request): Promise<Record<string, unknown>> {
  try {
    const value = await request.json();
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new CrmRouteError("A JSON object is required", 400);
    }
    return value as Record<string, unknown>;
  } catch (error) {
    if (error instanceof CrmRouteError) throw error;
    throw new CrmRouteError("A valid JSON body is required", 400);
  }
}

function requireUuid(value: unknown, fieldName: string) {
  const id = typeof value === "string" ? value.trim() : "";
  if (!UUID_PATTERN.test(id)) throw new CrmRouteError(`${fieldName} must be a valid identifier`, 400);
  return id;
}

function optionalText(value: unknown, maxLength: number, fieldName: string) {
  if (value !== null && typeof value !== "string") {
    throw new CrmRouteError(`${fieldName} must be a string or null`, 400);
  }
  const text = typeof value === "string" ? value.trim() : "";
  if (text.length > maxLength) throw new CrmRouteError(`${fieldName} must be ${maxLength} characters or fewer`, 400);
  return text || null;
}

const MAX_PAGE_SIZE = 100;
const MAX_OFFSET = 2_147_483_647;

function pageNumber(value: string | null, defaultValue: number, maximum: number, fieldName: string, minimum = 0) {
  if (value === null || value === "") return defaultValue;
  if (!/^\d+$/.test(value)) throw new CrmRouteError(`${fieldName} must be a non-negative integer`, 400);
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) throw new CrmRouteError(`${fieldName} is outside the supported range`, 400);
  return Math.min(Math.max(parsed, minimum), maximum);
}

function pageMetadata(total: number, offset: number, limit: number, rowCount: number) {
  const hasMore = offset + rowCount < total;
  return { total, offset, limit, hasMore, nextOffset: hasMore ? offset + limit : null };
}

function normalizeCrmMessageHistory(rows: Array<Record<string, unknown>>) {
  return rows.map((row) => ({
    ...row,
    status: row.status === "ACCEPTED" ? "SENT" : row.status === "UNKNOWN" ? "PENDING" : row.status,
    created_by: row.created_by ?? row.sent_by ?? null,
    created_by_name: row.created_by_name || row.sent_by_name || "Staff",
    created_by_email: row.created_by_email ?? row.sent_by_email ?? null,
  }));
}

function validDateOnly(value: unknown) {
  if (value == null || value === "") return null;
  const date = typeof value === "string" ? value.trim() : "";
  const parsed = new Date(`${date}T00:00:00.000Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) {
    throw new CrmRouteError("Choose a valid follow-up due date", 400);
  }
  return date;
}

export async function GET(request: Request) {
  try {
    const supabase = adminClient();
    const actor = await requireCrmActor(request, supabase);
    const url = new URL(request.url);
    if (url.searchParams.get("view") === "assignees") {
      const { data: staff, error: staffError } = await supabase
        .from("personal")
        .select("id, nombre, permissions")
        .order("nombre", { ascending: true })
        .limit(200);
      if (staffError) throw staffError;
      const assignees = [
        { id: actor.user.id, name: actor.name, email: actor.user.email || null },
        ...(staff || [])
          .filter((person) => String((person.permissions as { crm?: unknown } | null)?.crm ?? "true").toLowerCase() !== "false")
          .map((person) => ({ id: person.id, name: person.nombre || "Staff", email: null })),
      ].filter((person, index, rows) => rows.findIndex((candidate) => candidate.id === person.id) === index);
      return NextResponse.json({ assignees });
    }
    if (url.searchParams.get("view") === "open_followups") {
      const offset = pageNumber(url.searchParams.get("offset"), 0, MAX_OFFSET, "offset");
      const limit = pageNumber(url.searchParams.get("limit"), MAX_PAGE_SIZE, MAX_PAGE_SIZE, "limit", 1);
      const { data, error, count } = await supabase
        .from("crm_customer_followups")
        .select("id, customer_id, customer_name_snapshot, customer_account_number, title, details, due_date, priority, status, created_by, created_by_name, created_by_email, assignee_id, assignee_name, assignee_email, assigned_at, created_at, updated_at", { count: "exact" })
        .in("status", ["OPEN", "IN_PROGRESS"])
        .order("due_date", { ascending: true, nullsFirst: false })
        .order("id", { ascending: true })
        .range(offset, offset + limit - 1);
      if (error) throw error;
      const followups = data || [];
      const metadata = pageMetadata(count || 0, offset, limit, followups.length);
      return NextResponse.json({ followups, ...metadata });
    }

    const customerId = requireUuid(url.searchParams.get("customer_id"), "customer_id");
    const { data: customer, error: customerError } = await supabase
      .from("numero_cliente")
      .select("id")
      .eq("id", customerId)
      .maybeSingle();
    if (customerError) throw customerError;
    if (!customer) throw new CrmRouteError("Customer not found", 404);

    const section = url.searchParams.get("section");
    const validSections = ["notes", "followups", "followupEvents", "contactHistory", "messages"] as const;
    if (section !== null && !validSections.includes(section as (typeof validSections)[number])) {
      throw new CrmRouteError("Choose a valid customer history section", 400);
    }
    const sectionsToLoad = section
      ? [section as (typeof validSections)[number]]
      : [...validSections];
    const historyQuery = (historySection: (typeof validSections)[number], pageOffset: number, pageLimit: number) => {
      const rangeEnd = pageOffset + pageLimit - 1;
      if (historySection === "notes") {
        return supabase.from("crm_customer_notes")
          .select("id, customer_id, customer_name_snapshot, customer_account_number, body, created_by, created_by_name, created_by_email, created_at, archived_at, archived_by, archived_by_name, archived_by_email, archive_reason", { count: "exact" })
          .eq("customer_id", customerId).order("created_at", { ascending: false }).order("id", { ascending: false })
          .range(pageOffset, rangeEnd);
      }
      if (historySection === "followups") {
        return supabase.from("crm_customer_followups")
          .select("id, customer_id, customer_name_snapshot, customer_account_number, title, details, due_date, priority, status, created_by, created_by_name, created_by_email, assignee_id, assignee_name, assignee_email, assigned_at, created_at, updated_at, completed_at", { count: "exact" })
          .eq("customer_id", customerId).order("created_at", { ascending: false }).order("id", { ascending: false })
          .range(pageOffset, rangeEnd);
      }
      if (historySection === "followupEvents") {
        return supabase.from("crm_customer_followup_events")
          .select("id, follow_up_id, customer_id, event_type, from_status, to_status, actor_id, actor_name, actor_email, details, created_at", { count: "exact" })
          .eq("customer_id", customerId).order("created_at", { ascending: false }).order("id", { ascending: false })
          .range(pageOffset, rangeEnd);
      }
      if (historySection === "messages") {
        return supabase.from("crm_customer_messages")
          .select("id, customer_id, customer_name_snapshot, customer_account_number, recipient_email, subject, body, template_key, template_options, language_code, status, provider_message_id, provider_error, created_by, created_by_name, created_by_email, sent_by, sent_by_name, sent_by_email, created_at, updated_at, sent_at, opened_at", { count: "exact" })
          .eq("customer_id", customerId).order("created_at", { ascending: false }).order("id", { ascending: false })
          .range(pageOffset, rangeEnd);
      }
      return supabase.from("staff_action_logs")
        .select("id, actor_name, actor_email, action, details, created_at", { count: "exact" })
        .eq("entity_type", "numero_cliente").eq("entity_id", customerId).eq("action", "crm_customer_contact_updated")
        .order("created_at", { ascending: false }).order("id", { ascending: false })
        .range(pageOffset, rangeEnd);
    };

    if (section) {
      const offset = pageNumber(url.searchParams.get("offset"), 0, MAX_OFFSET, "offset");
      const limit = pageNumber(url.searchParams.get("limit"), 50, MAX_PAGE_SIZE, "limit", 1);
      const result = await historyQuery(section as (typeof validSections)[number], offset, limit);
      if (result.error) throw result.error;
      const rawRows = result.data || [];
      const rows = section === "messages" ? normalizeCrmMessageHistory(rawRows as Array<Record<string, unknown>>) : rawRows;
      return NextResponse.json({
        [section]: rows,
        ...pageMetadata(result.count || 0, offset, limit, rows.length),
      });
    }

    const legacyOffset = 0;
    const legacyLimit = 50;
    const [notesResult, followupsResult, eventsResult, contactHistoryResult, messagesResult] = await Promise.all(
      sectionsToLoad.map((historySection) => historyQuery(historySection, legacyOffset, legacyLimit)),
    );
    for (const result of [notesResult, followupsResult, eventsResult, contactHistoryResult, messagesResult]) {
      if (result.error) throw result.error;
    }

    const historyResults = {
      notes: notesResult,
      followups: followupsResult,
      followupEvents: eventsResult,
      contactHistory: contactHistoryResult,
      messages: messagesResult,
    };
    const historyPages = Object.fromEntries(validSections.map((historySection) => {
      const result = historyResults[historySection];
      const rows = result.data || [];
      return [historySection, pageMetadata(result.count || 0, legacyOffset, legacyLimit, rows.length)];
    }));

    return NextResponse.json({
      notes: notesResult.data || [],
      followups: followupsResult.data || [],
      followupEvents: eventsResult.data || [],
      contactHistory: contactHistoryResult.data || [],
      messages: normalizeCrmMessageHistory((messagesResult.data || []) as Array<Record<string, unknown>>),
      historyPages,
    });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function PATCH(request: Request) {
  try {
    const supabase = adminClient();
    const actor = await requireCrmActor(request, supabase);
    const body = await readJson(request);
    const action = String(body.action || "");

    if (action === "archive_note") {
      const noteId = requireUuid(body.note_id, "note_id");
      const archiveReason = optionalText(body.archive_reason, 500, "Archive reason");
      if (actor.role !== "admin") throw new CrmRouteError("Only an administrator can archive CRM notes", 403);
      const { data, error } = await supabase.rpc("crm_archive_customer_note", {
        p_actor_id: actor.user.id,
        p_actor_name: actor.name,
        p_actor_email: actor.user.email || null,
        p_note_id: noteId,
        p_archive_reason: archiveReason,
      });
      if (error) throw error;
      return NextResponse.json({ ok: true, note: data });
    }

    if (action === "update_contact") {
      const customerId = requireUuid(body.customer_id, "customer_id");
      if (body.contact !== undefined && (!body.contact || typeof body.contact !== "object" || Array.isArray(body.contact))) {
        throw new CrmRouteError("Contact must be an object", 400);
      }
      const contact = (body.contact || {}) as Record<string, unknown>;
      const { data: currentCustomer, error: customerError } = await supabase
        .from("numero_cliente")
        .select("id, nombre, email, telefono, puerto")
        .eq("id", customerId)
        .maybeSingle();
      if (customerError) throw customerError;
      if (!currentCustomer) throw new CrmRouteError("Customer not found", 404);

      if (Object.prototype.hasOwnProperty.call(contact, "nombre") && typeof contact.nombre !== "string") {
        throw new CrmRouteError("Customer name must be a string", 400);
      }
      const name = Object.prototype.hasOwnProperty.call(contact, "nombre")
        ? (contact.nombre as string).trim()
        : currentCustomer.nombre;
      const email = Object.prototype.hasOwnProperty.call(contact, "email")
        ? optionalText(contact.email, 254, "Email")
        : currentCustomer.email;
      const phone = Object.prototype.hasOwnProperty.call(contact, "telefono")
        ? optionalText(contact.telefono, 60, "Phone")
        : currentCustomer.telefono;
      const port = Object.prototype.hasOwnProperty.call(contact, "puerto")
        ? optionalText(contact.puerto, 120, "Location")
        : currentCustomer.puerto;
      if (!name || name.length > 160) throw new CrmRouteError("Customer name is required and must be 160 characters or fewer", 400);
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new CrmRouteError("Enter a valid email address", 400);

      const { data, error } = await supabase.rpc("crm_update_customer_contact", {
        p_actor_id: actor.user.id,
        p_actor_name: actor.name,
        p_actor_email: actor.user.email || null,
        p_customer_id: customerId,
        p_name: name,
        p_email: email,
        p_phone: phone,
        p_port: port,
        p_ip_address: request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || null,
        p_user_agent: request.headers.get("user-agent") || null,
      });
      if (error) throw error;
      return NextResponse.json({ ok: true, customer: data });
    }

    if (action === "update_followup_status") {
      const followUpId = requireUuid(body.follow_up_id, "follow_up_id");
      const status = String(body.status || "") as FollowUpStatus;
      if (!FOLLOWUP_STATUSES.includes(status)) throw new CrmRouteError("Choose a valid follow-up status", 400);
      const { data, error } = await supabase.rpc("crm_change_followup_status", {
        p_actor_id: actor.user.id,
        p_actor_name: actor.name,
        p_actor_email: actor.user.email || null,
        p_follow_up_id: followUpId,
        p_status: status,
      });
      if (error) throw error;
      return NextResponse.json({ ok: true, followup: data });
    }

    if (action === "assign_followup") {
      const followUpId = requireUuid(body.follow_up_id, "follow_up_id");
      const assigneeId = body.assignee_id == null || body.assignee_id === "" ? null : requireUuid(body.assignee_id, "assignee_id");
      const { data, error } = await supabase.rpc("crm_assign_followup", {
        p_actor_id: actor.user.id,
        p_actor_name: actor.name,
        p_actor_email: actor.user.email || null,
        p_follow_up_id: followUpId,
        p_assignee_id: assigneeId,
      });
      if (error) throw error;
      return NextResponse.json({ ok: true, followup: data });
    }

    throw new CrmRouteError("Unsupported CRM update action", 400);
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const supabase = adminClient();
    const actor = await requireCrmActor(request, supabase);
    const body = await readJson(request);
    const action = String(body.action || "");
    const customerId = requireUuid(body.customer_id, "customer_id");

    if (action === "send_message") {
      const messageId = requireUuid(body.message_id, "message_id");
      const subject = typeof body.subject === "string" ? body.subject.trim() : "";
      const messageBody = typeof body.body === "string" ? body.body.trim() : "";
      const templateKey = String(body.template_key ?? "CUSTOM");
      if (!CRM_MESSAGE_TEMPLATES.includes(templateKey as (typeof CRM_MESSAGE_TEMPLATES)[number])) {
        throw new CrmRouteError("Choose a valid CRM email preset", 400);
      }
      const messageLanguage = String(body.language_code ?? "EN");
      if (!CRM_MESSAGE_LANGUAGES.includes(messageLanguage as (typeof CRM_MESSAGE_LANGUAGES)[number])) {
        throw new CrmRouteError("Choose English or Spanish for the email language", 400);
      }
      const rawTemplateOptions = body.template_options == null ? {} : body.template_options;
      if (!rawTemplateOptions || typeof rawTemplateOptions !== "object" || Array.isArray(rawTemplateOptions)) {
        throw new CrmRouteError("Email preset options must be an object", 400);
      }
      const templateOptionsInput = rawTemplateOptions as Record<string, unknown>;
      const allowedTemplateOptions = ["include_unpaid_invoices", "include_pickup_boxes"];
      if (Object.keys(templateOptionsInput).some((key) => !allowedTemplateOptions.includes(key))) {
        throw new CrmRouteError("Choose valid email preset options", 400);
      }
      for (const option of allowedTemplateOptions) {
        if (templateOptionsInput[option] !== undefined && typeof templateOptionsInput[option] !== "boolean") {
          throw new CrmRouteError("Email preset options must be true or false", 400);
        }
      }
      const templateOptions = {
        include_unpaid_invoices: templateOptionsInput.include_unpaid_invoices === true,
        include_pickup_boxes: templateOptionsInput.include_pickup_boxes === true,
      };
      const subjectError = validateCrmMessageSubject(subject);
      const messageError = validateCrmMessageBody(messageBody);
      if (subjectError) throw new CrmRouteError(subjectError, 400);
      if (messageError) throw new CrmRouteError(messageError, 400);
      if (!RESEND_API_KEY) {
        return NextResponse.json({ error: "CRM email is not configured. No message was sent.", retryable: false }, { status: 503 });
      }
      const openToken = createCrmEmailOpenToken(messageId);
      const openTokenHash = hashCrmEmailOpenToken(openToken);
      if (!openTokenHash) throw new Error("CRM email open token could not be created");

      // Refresh the customer immediately before starting the message. The CRM page can
      // hold a stale customer object after contact details change; the RPC also reads
      // the row server-side, but this preflight makes the UUID mismatch/state failure
      // explicit and prevents an opaque CUSTOMER_EMAIL_REQUIRED response.
      const { data: refreshedCustomer, error: customerRefreshError } = await supabase
        .from("numero_cliente")
        .select("id, numero_cliente, email")
        .eq("id", customerId)
        .maybeSingle();
      if (customerRefreshError) throw customerRefreshError;
      const refreshedEmail = typeof refreshedCustomer?.email === "string" ? refreshedCustomer.email.trim() : "";
      const hasValidRefreshedEmail = refreshedEmail.length >= 3
        && refreshedEmail.length <= 254
        && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(refreshedEmail);
      console.info("[CRM] send_message customer refresh", {
        customerId,
        accountNumber: refreshedCustomer?.numero_cliente ?? null,
        hasEmail: Boolean(refreshedEmail),
        hasValidEmail: hasValidRefreshedEmail,
      });
      if (!refreshedCustomer) throw new CrmRouteError("Customer was not found. Refresh CRM and select the customer again.", 404);
      if (!hasValidRefreshedEmail) {
        throw new CrmRouteError("Customer email is required. Update the customer contact details and try again.", 400);
      }

      const { data: pendingData, error: startError } = await supabase.rpc("crm_start_customer_message", {
        p_message_id: messageId,
        p_actor_id: actor.user.id,
        p_actor_name: actor.name,
        p_actor_email: actor.user.email || null,
        p_customer_id: customerId,
        p_open_token_hash: openTokenHash,
        p_subject: subject,
        p_body: messageBody,
        p_template_key: templateKey,
        p_template_options: templateOptions,
        p_language_code: messageLanguage,
      });
      if (startError) throw startError;
      const pending = pendingData as Record<string, unknown> | null;
      if (!pending || pending.id !== messageId) throw new Error("CRM could not prepare the message record");
      if (pending.status === "SENT") {
        return NextResponse.json({ ok: true, alreadySent: true, accepted: true, message: pending });
      }
      if (pending.status === "FAILED") {
        return NextResponse.json({ error: "This send attempt failed. Review its history and submit a new attempt if you still want to send the message.", retryable: false, message: pending }, { status: 409 });
      }
      const createdAt = typeof pending.created_at === "string" ? Date.parse(pending.created_at) : NaN;
      if (!Number.isFinite(createdAt) || Date.now() - createdAt > 23 * 60 * 60 * 1000) {
        return NextResponse.json({ error: "This message is still pending but its safe retry window has passed. Check the Resend dashboard before sending another copy.", retryable: false, message: pending }, { status: 409 });
      }
      const recipient = String(pending.recipient_email || "");

      let resendResponse: Response;
      try {
        resendResponse = await fetch("https://api.resend.com/emails", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${RESEND_API_KEY}`,
            "Content-Type": "application/json",
            "Idempotency-Key": messageId,
          },
          body: JSON.stringify({
            from: RESEND_FROM,
            to: [recipient],
            subject,
            text: messageBody,
            html: buildCrmCustomerEmailHtml(messageBody, buildCrmEmailOpenPixelUrl(openToken)),
          }),
        });
      } catch {
        return NextResponse.json({ error: "We could not confirm whether Resend accepted the email. The message remains pending; retrying this same attempt is protected against duplicates for 24 hours.", retryable: true, accepted: false, message_id: messageId }, { status: 502 });
      }

      const providerPayload = await resendResponse.json().catch(() => ({})) as Record<string, unknown>;
      if (!resendResponse.ok) {
        const providerErrorObject = providerPayload.error && typeof providerPayload.error === "object"
          ? providerPayload.error as Record<string, unknown>
          : {};
        const providerErrorCode = String(providerErrorObject.name || providerErrorObject.code || "");
        const providerError = String(providerErrorObject.message || providerPayload.message || `Resend returned HTTP ${resendResponse.status}`).slice(0, 1000);
        const retryable = resendResponse.status >= 500 || resendResponse.status === 429 || resendResponse.status === 409;
        if (!retryable) {
          const { error: finishError } = await supabase.rpc("crm_finish_customer_message", {
            p_message_id: messageId,
            p_status: "FAILED",
            p_provider_message_id: null,
            p_provider_error: providerError,
          });
          if (finishError) console.error("CRM email failure status could not be recorded:", finishError.message);
        }
        const error = providerErrorCode === "concurrent_idempotent_requests"
          ? "Resend is still processing this message. Retry the same attempt shortly."
          : retryable
            ? "Resend did not confirm the message yet. The send attempt remains pending; retry it rather than composing a duplicate."
            : "Resend rejected the email. Review the message history and correct the issue before trying again.";
        return NextResponse.json({ error, retryable, accepted: false, message_id: messageId }, { status: retryable ? 503 : 502 });
      }

      const providerMessageId = typeof providerPayload.id === "string" ? providerPayload.id : null;
      const { data: sentData, error: finishError } = await supabase.rpc("crm_finish_customer_message", {
        p_message_id: messageId,
        p_status: "SENT",
        p_provider_message_id: providerMessageId,
        p_provider_error: null,
      });
      if (finishError) {
        console.error("CRM email was accepted by Resend but its status could not be recorded:", finishError.message);
        return NextResponse.json({ error: "Resend accepted the message, but CRM could not confirm its status. Check message history before sending another copy.", retryable: true, accepted: true, message_id: messageId }, { status: 503 });
      }
      return NextResponse.json({ ok: true, accepted: true, deliveryConfirmed: false, message: sentData }, { status: 201 });
    }

    if (action === "add_note") {
      const note = typeof body.body === "string" ? body.body.trim() : "";
      if (!note || note.length > 5000) throw new CrmRouteError("A note from 1 to 5,000 characters is required", 400);
      const { data, error } = await supabase.rpc("crm_add_customer_note", {
        p_actor_id: actor.user.id,
        p_actor_name: actor.name,
        p_actor_email: actor.user.email || null,
        p_customer_id: customerId,
        p_body: note,
      });
      if (error) throw error;
      return NextResponse.json({ ok: true, note: data }, { status: 201 });
    }

    if (action === "create_followup") {
      const title = typeof body.title === "string" ? body.title.trim() : "";
      const details = typeof body.details === "string" ? body.details.trim() : "";
      const dueDate = validDateOnly(body.due_date);
      const priority = String(body.priority || "NORMAL") as FollowUpPriority;
      const assigneeId = body.assignee_id == null || body.assignee_id === "" ? null : requireUuid(body.assignee_id, "assignee_id");
      if (title.length < 2 || title.length > 160) throw new CrmRouteError("Follow-up title must be between 2 and 160 characters", 400);
      if (details.length > 5000) throw new CrmRouteError("Follow-up details must be 5,000 characters or fewer", 400);
      if (!FOLLOWUP_PRIORITIES.includes(priority)) throw new CrmRouteError("Choose a valid follow-up priority", 400);
      const { data, error } = await supabase.rpc("crm_create_followup", {
        p_actor_id: actor.user.id,
        p_actor_name: actor.name,
        p_actor_email: actor.user.email || null,
        p_customer_id: customerId,
        p_title: title,
        p_details: details,
        p_due_date: dueDate,
        p_priority: priority,
        p_assignee_id: assigneeId,
      });
      if (error) throw error;
      return NextResponse.json({ ok: true, followup: data }, { status: 201 });
    }

    throw new CrmRouteError("Unsupported CRM create action", 400);
  } catch (error) {
    return errorResponse(error);
  }
}
