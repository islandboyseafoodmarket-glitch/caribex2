import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import {
  decodeCrmHistoryCursor,
  encodeCrmHistoryCursor,
  parseCrmHistoryActor,
  parseCrmHistoryDate,
  parseCrmHistoryLimit,
  parseCrmHistoryType,
} from "../../../../lib/crm-history";

export const dynamic = "force-dynamic";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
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

async function requireAdmin(request: Request, supabase: ReturnType<typeof adminClient>) {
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
  if (!admin) throw new CrmRouteError("Administrator access is required", 403);
  // Match the shared staff-action-log convention and avoid trusting user-editable
  // profile metadata as the actor's audit identity. The verified user ID/email
  // remain attached to each CRM record.
  return { user: data.user, name: "Admin" };
}

function errorResponse(error: unknown) {
  const message = error instanceof Error ? error.message : String((error as { message?: unknown })?.message || "CRM request failed");
  if (error instanceof CrmRouteError) return NextResponse.json({ error: message }, { status: error.status });
  if (/CUSTOMER_NOT_FOUND|CRM_FOLLOWUP_NOT_FOUND/.test(message)) return NextResponse.json({ error: "Customer or follow-up task was not found" }, { status: 404 });
  if (/CUSTOMER_EMAIL_ALREADY_IN_USE/.test(message)) return NextResponse.json({ error: "That email address is already used by another customer" }, { status: 409 });
  if (/CUSTOMER_EMAIL_MISSING_OR_INVALID/.test(message)) return NextResponse.json({ error: "A valid saved customer email address is required" }, { status: 400 });
  if (/CRM_MESSAGE_IDEMPOTENCY_CONFLICT/.test(message)) return NextResponse.json({ error: "This message request ID was already used for different content" }, { status: 409 });
  if (/ADMIN_ACTOR_REQUIRED|SERVICE_ROLE_REQUIRED/.test(message)) return NextResponse.json({ error: "Administrator access is required" }, { status: 403 });
  if (/INVALID_|REQUIRED|must be|invalid/i.test(message)) return NextResponse.json({ error: message }, { status: 400 });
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
  const text = typeof value === "string" ? value.trim() : "";
  if (text.length > maxLength) throw new CrmRouteError(`${fieldName} must be ${maxLength} characters or fewer`, 400);
  return text || null;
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

async function crmAssignees(supabase: ReturnType<typeof adminClient>) {
  const [adminsResult, staffResult] = await Promise.all([
    supabase.from("administradores").select("id, rol").order("id", { ascending: true }).limit(100),
    supabase.from("personal").select("id, nombre, nombre_personal, rol").order("id", { ascending: true }).limit(300),
  ]);
  if (adminsResult.error) throw adminsResult.error;
  if (staffResult.error) throw staffResult.error;
  const adminIds = new Set((adminsResult.data || []).map((row) => row.id));
  const staff = (staffResult.data || []).filter((row) => !adminIds.has(row.id)).map((row) => ({
    id: row.id,
    name: row.nombre || row.nombre_personal || `Staff · ${String(row.id).slice(0, 8)}`,
    role: "Staff",
  }));
  const admins = await Promise.all((adminsResult.data || []).map(async (row) => {
    const { data } = await supabase.auth.admin.getUserById(row.id);
    return {
      id: row.id,
      name: data.user?.email ? `Admin · ${data.user.email}` : `Admin · ${String(row.id).slice(0, 8)}`,
      role: "Admin",
    };
  }));
  return [...admins, ...staff].sort((a, b) => a.name.localeCompare(b.name));
}

function validPageNumber(value: string | null) {
  if (value === null || value.trim() === "") return 0;
  if (!/^\d+$/.test(value.trim())) throw new CrmRouteError("page must be a whole number", 400);
  const page = Number(value);
  if (!Number.isSafeInteger(page) || page > 10000) throw new CrmRouteError("page must be between 0 and 10000", 400);
  return page;
}

function escapeIlike(value: string) {
  return value.replace(/[\\%_]/g, "\\$&");
}

export async function GET(request: Request) {
  try {
    const supabase = adminClient();
    const actor = await requireAdmin(request, supabase);
    const url = new URL(request.url);
    const view = url.searchParams.get("view");
    if (view === "assignees") {
      return NextResponse.json({ assignees: await crmAssignees(supabase) });
    }
    if (view === "worklist") {
      const limit = parseCrmHistoryLimit(url.searchParams.get("limit"));
      const page = validPageNumber(url.searchParams.get("page"));
      const statusValue = url.searchParams.get("status") || "OPEN,IN_PROGRESS";
      const statuses = statusValue === "all" ? null : statusValue.split(",").map((item) => item.trim());
      if (statuses?.some((status) => !FOLLOWUP_STATUSES.includes(status as FollowUpStatus))) {
        throw new CrmRouteError("Choose a valid follow-up status", 400);
      }
      const priority = url.searchParams.get("priority");
      if (priority && priority !== "all" && !FOLLOWUP_PRIORITIES.includes(priority as FollowUpPriority)) {
        throw new CrmRouteError("Choose a valid follow-up priority", 400);
      }
      const ownerId = url.searchParams.get("owner_id");
      const dueFrom = parseCrmHistoryDate(url.searchParams.get("due_from"), "due_from");
      const dueTo = parseCrmHistoryDate(url.searchParams.get("due_to"), "due_to");
      if (dueFrom && dueTo && dueFrom > dueTo) throw new CrmRouteError("due_from must be on or before due_to", 400);
      const search = (url.searchParams.get("q") || "").trim();
      if (search.length > 100) throw new CrmRouteError("Search must be 100 characters or fewer", 400);
      let query = supabase
        .from("crm_customer_followups")
        .select("id, customer_id, customer_name_snapshot, customer_account_number, title, details, due_date, priority, status, assigned_to, assigned_to_name_snapshot, created_by_name, created_at, updated_at")
        .order("due_date", { ascending: true, nullsFirst: false })
        .order("created_at", { ascending: false })
        .order("id", { ascending: false });
      if (statuses) query = query.in("status", statuses);
      if (priority && priority !== "all") query = query.eq("priority", priority);
      if (ownerId === "unassigned") query = query.is("assigned_to", null);
      else if (ownerId) query = query.eq("assigned_to", requireUuid(ownerId, "owner_id"));
      if (dueFrom) query = query.gte("due_date", dueFrom);
      if (dueTo) query = query.lte("due_date", dueTo);
      if (search.length >= 2) query = query.ilike("title", `%${escapeIlike(search)}%`);
      const start = page * limit;
      const { data, error } = await query.range(start, start + limit);
      if (error) throw error;
      const rows = data || [];
      return NextResponse.json({ followups: rows.slice(0, limit), page, limit, has_more: rows.length > limit });
    }
    if (view === "open_followups") {
      const { data, error } = await supabase
        .from("crm_customer_followups")
        .select("id, customer_id, title, due_date, priority, status, assigned_to, assigned_to_name_snapshot")
        .in("status", ["OPEN", "IN_PROGRESS"])
        .not("customer_id", "is", null)
        .order("due_date", { ascending: true, nullsFirst: false })
        .limit(500);
      if (error) throw error;
      return NextResponse.json({ followups: data || [] });
    }
    if (view === "activity") {
      const customerId = requireUuid(url.searchParams.get("customer_id"), "customer_id");
      const search = (url.searchParams.get("q") || "").trim();
      if (search.length > 120) throw new CrmRouteError("Search must be 120 characters or fewer", 400);
      const type = parseCrmHistoryType(url.searchParams.get("type"));
      const actorId = parseCrmHistoryActor(url.searchParams.get("actor_id"));
      const dateFrom = parseCrmHistoryDate(url.searchParams.get("from"), "from");
      const dateTo = parseCrmHistoryDate(url.searchParams.get("to"), "to");
      if (dateFrom && dateTo && dateFrom > dateTo) throw new CrmRouteError("from must be on or before to", 400);
      const limit = parseCrmHistoryLimit(url.searchParams.get("limit"));
      const cursor = decodeCrmHistoryCursor(url.searchParams.get("cursor"));
      const { data, error } = await supabase.rpc("crm_customer_history_page", {
        p_actor_id: actor.user.id,
        p_customer_id: customerId,
        p_search: search.length >= 2 ? search : null,
        p_type: type,
        p_actor_filter: actorId,
        p_date_from: dateFrom,
        p_date_to: dateTo,
        p_limit: limit,
        p_cursor_created_at: cursor?.created_at ?? null,
        p_cursor_order: cursor?.sort_order ?? null,
        p_cursor_id: cursor?.id ?? null,
      });
      if (error) throw error;
      const result = data && typeof data === "object" ? data as Record<string, unknown> : {};
      return NextResponse.json({
        items: Array.isArray(result.items) ? result.items : [],
        actors: Array.isArray(result.actors) ? result.actors : [],
        has_more: result.has_more === true,
        next_cursor: encodeCrmHistoryCursor(result.next_cursor as Parameters<typeof encodeCrmHistoryCursor>[0]),
      });
    }
    if (view === "messages") {
      const customerId = requireUuid(url.searchParams.get("customer_id"), "customer_id");
      const { data: customer, error: customerError } = await supabase.from("numero_cliente").select("id").eq("id", customerId).maybeSingle();
      if (customerError) throw customerError;
      if (!customer) throw new CrmRouteError("Customer not found", 404);
      const { data, error } = await supabase
        .from("crm_customer_messages")
        .select("id, customer_name_snapshot, customer_account_number, recipient_email, subject, body, status, provider_message_id, provider_error, sent_by_name, created_at, updated_at")
        .eq("customer_id", customerId)
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .limit(50);
      if (error) throw error;
      return NextResponse.json({ messages: data || [], provider_configured: Boolean(process.env.RESEND_API_KEY) });
    }
    const customerId = requireUuid(url.searchParams.get("customer_id"), "customer_id");
    const { data: customer, error: customerError } = await supabase
      .from("numero_cliente")
      .select("id")
      .eq("id", customerId)
      .maybeSingle();
    if (customerError) throw customerError;
    if (!customer) throw new CrmRouteError("Customer not found", 404);

    const [notesResult, followupsResult, contactHistoryResult] = await Promise.all([
      supabase
        .from("crm_customer_notes")
        .select("id, customer_id, customer_name_snapshot, customer_account_number, body, created_by, created_by_name, created_by_email, created_at")
        .eq("customer_id", customerId)
        .order("created_at", { ascending: false })
        .limit(100),
      supabase
        .from("crm_customer_followups")
        .select("id, customer_id, customer_name_snapshot, customer_account_number, title, details, due_date, priority, status, assigned_to, assigned_to_name_snapshot, created_by, created_by_name, created_by_email, created_at, updated_at, completed_at")
        .eq("customer_id", customerId)
        .order("created_at", { ascending: false })
        .limit(100),
      supabase
        .from("staff_action_logs")
        .select("id, actor_name, actor_email, action, details, created_at")
        .eq("entity_type", "numero_cliente")
        .eq("entity_id", customerId)
        .eq("action", "crm_customer_contact_updated")
        .order("created_at", { ascending: false })
        .limit(50),
    ]);
    if (notesResult.error) throw notesResult.error;
    if (followupsResult.error) throw followupsResult.error;
    if (contactHistoryResult.error) throw contactHistoryResult.error;

    const followups = followupsResult.data || [];
    const followupIds = followups.map((item) => item.id);
    const eventsResult = followupIds.length
      ? await supabase
          .from("crm_customer_followup_events")
          .select("id, follow_up_id, customer_id, event_type, from_status, to_status, actor_id, actor_name, actor_email, details, created_at")
          .in("follow_up_id", followupIds)
          .order("created_at", { ascending: false })
          .limit(500)
      : { data: [], error: null };
    if (eventsResult.error) throw eventsResult.error;

    return NextResponse.json({
      notes: notesResult.data || [],
      followups,
      followupEvents: eventsResult.data || [],
      contactHistory: contactHistoryResult.data || [],
    });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function PATCH(request: Request) {
  try {
    const supabase = adminClient();
    const actor = await requireAdmin(request, supabase);
    const body = await readJson(request);
    const action = String(body.action || "");

    if (action === "update_contact") {
      const customerId = requireUuid(body.customer_id, "customer_id");
      const contact = body.contact && typeof body.contact === "object" && !Array.isArray(body.contact)
        ? body.contact as Record<string, unknown>
        : {};
      const name = typeof contact.nombre === "string" ? contact.nombre.trim() : "";
      const email = optionalText(contact.email, 254, "Email");
      const phone = optionalText(contact.telefono, 60, "Phone");
      const port = optionalText(contact.puerto, 120, "Location");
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
      const assigneeId = body.assigned_to == null || body.assigned_to === "" ? null : requireUuid(body.assigned_to, "assigned_to");
      const options = assigneeId ? await crmAssignees(supabase) : [];
      const assignee = assigneeId ? options.find((option) => option.id === assigneeId) : null;
      if (assigneeId && !assignee) throw new CrmRouteError("Choose an active Admin or staff task owner", 400);
      const { data, error } = await supabase.rpc("crm_assign_followup", {
        p_actor_id: actor.user.id,
        p_actor_name: actor.name,
        p_actor_email: actor.user.email || null,
        p_follow_up_id: followUpId,
        p_assigned_to: assigneeId,
        p_assigned_to_name: assignee?.name || null,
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
    const actor = await requireAdmin(request, supabase);
    const body = await readJson(request);
    const action = String(body.action || "");
    const customerId = requireUuid(body.customer_id, "customer_id");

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

    if (action === "send_message") {
      const subject = typeof body.subject === "string" ? body.subject.trim() : "";
      const messageBody = typeof body.message_body === "string" ? body.message_body.trim() : "";
      const idempotencyKey = requireUuid(body.idempotency_key, "idempotency_key");
      if (!subject || subject.length > 160) throw new CrmRouteError("Subject must be between 1 and 160 characters", 400);
      if (!messageBody || messageBody.length > 10000) throw new CrmRouteError("Message must be between 1 and 10,000 characters", 400);
      const apiKey = process.env.RESEND_API_KEY;
      if (!apiKey) throw new CrmRouteError("Email sending is not configured. Ask an administrator to configure the email provider.", 503);

      const { data: savedMessage, error: beginError } = await supabase.rpc("crm_begin_customer_message", {
        p_actor_id: actor.user.id,
        p_actor_name: actor.name,
        p_actor_email: actor.user.email || null,
        p_customer_id: customerId,
        p_subject: subject,
        p_body: messageBody,
        p_idempotency_key: idempotencyKey,
      });
      if (beginError) throw beginError;
      const beginResult = savedMessage as { message?: Record<string, unknown>; created?: boolean };
      const message = beginResult.message || {};
      if (message.status === "ACCEPTED") return NextResponse.json({ ok: true, message, duplicate: true });
      if (message.status === "UNKNOWN") throw new CrmRouteError("The provider response for this message is unknown. Check message history before trying again.", 409);
      if (message.status === "PENDING" && beginResult.created !== true) throw new CrmRouteError("This message attempt is already in progress. Check message history before trying again.", 409);
      if (message.status !== "PENDING" && message.status !== "FAILED") throw new CrmRouteError("This message attempt cannot be sent again", 409);

      const finish = async (status: "ACCEPTED" | "FAILED" | "UNKNOWN", providerMessageId: string | null, providerError: string | null) => {
        const result = await supabase.rpc("crm_finish_customer_message", {
          p_actor_id: actor.user.id,
          p_message_id: String(message.id),
          p_status: status,
          p_provider_message_id: providerMessageId,
          p_provider_error: providerError,
        });
        if (result.error) throw result.error;
        return result.data;
      };

      let providerResponse: Response;
      try {
        providerResponse = await fetch("https://api.resend.com/emails", {
          method: "POST",
          headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json", "Idempotency-Key": idempotencyKey },
          body: JSON.stringify({
            from: process.env.CRM_EMAIL_FROM || "CARIBEX <no-reply@caribexlogisticsgroup.com>",
            reply_to: "info@caribexlogisticsgroup.com",
            to: [String(message.recipient_email)],
            subject,
            text: messageBody,
          }),
        });
      } catch {
        try {
          await finish("UNKNOWN", null, "Provider response was not confirmed; check provider history before retrying.");
        } catch {
          console.error("CRM message state could not be updated after a provider network error");
        }
        return NextResponse.json({ error: "The email provider response could not be confirmed. Check message history before trying again." }, { status: 502 });
      }

      const providerPayload = await providerResponse.json().catch(() => ({})) as { id?: unknown };
      if (!providerResponse.ok) {
        const ambiguous = providerResponse.status >= 500;
        let updated = null;
        try {
          updated = await finish(ambiguous ? "UNKNOWN" : "FAILED", null, `Email provider returned HTTP ${providerResponse.status}`);
        } catch {
          // Keep provider errors and customer message content out of logs.
        }
        return NextResponse.json({
          error: ambiguous
            ? "The email provider response was not conclusive. Check message history before trying again."
            : `The email provider rejected the message (HTTP ${providerResponse.status}).`,
          message: updated,
        }, { status: 502 });
      }

      try {
        const updated = await finish("ACCEPTED", typeof providerPayload.id === "string" ? providerPayload.id : null, null);
        return NextResponse.json({ ok: true, provider_accepted: true, history_updated: true, message: updated });
      } catch {
        return NextResponse.json({
          ok: true,
          provider_accepted: true,
          history_updated: false,
          message: { ...message, status: "PENDING" },
          notice: "The provider accepted the email, but the CRM could not update its final history status. Do not resend it.",
        }, { status: 202 });
      }
    }

    if (action === "create_followup") {
      const title = typeof body.title === "string" ? body.title.trim() : "";
      const details = typeof body.details === "string" ? body.details.trim() : "";
      const dueDate = validDateOnly(body.due_date);
      const priority = String(body.priority || "NORMAL") as FollowUpPriority;
      const assigneeId = body.assigned_to == null || body.assigned_to === "" ? null : requireUuid(body.assigned_to, "assigned_to");
      if (title.length < 2 || title.length > 160) throw new CrmRouteError("Follow-up title must be between 2 and 160 characters", 400);
      if (details.length > 5000) throw new CrmRouteError("Follow-up details must be 5,000 characters or fewer", 400);
      if (!FOLLOWUP_PRIORITIES.includes(priority)) throw new CrmRouteError("Choose a valid follow-up priority", 400);
      const options = assigneeId ? await crmAssignees(supabase) : [];
      const assignee = assigneeId ? options.find((option) => option.id === assigneeId) : null;
      if (assigneeId && !assignee) throw new CrmRouteError("Choose an active Admin or staff task owner", 400);
      const { data, error } = await supabase.rpc("crm_create_followup_with_owner", {
        p_actor_id: actor.user.id,
        p_actor_name: actor.name,
        p_actor_email: actor.user.email || null,
        p_customer_id: customerId,
        p_title: title,
        p_details: details,
        p_due_date: dueDate,
        p_priority: priority,
        p_assigned_to: assigneeId,
        p_assigned_to_name: assignee?.name || null,
      });
      if (error) throw error;
      return NextResponse.json({ ok: true, followup: data }, { status: 201 });
    }

    throw new CrmRouteError("Unsupported CRM create action", 400);
  } catch (error) {
    return errorResponse(error);
  }
}
