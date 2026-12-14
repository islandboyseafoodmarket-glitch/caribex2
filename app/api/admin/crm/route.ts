import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";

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
  if (/ADMIN_ACTOR_REQUIRED|SERVICE_ROLE_REQUIRED/.test(message)) return NextResponse.json({ error: "Administrator access is required" }, { status: 403 });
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

export async function GET(request: Request) {
  try {
    const supabase = adminClient();
    await requireAdmin(request, supabase);
    const url = new URL(request.url);
    if (url.searchParams.get("view") === "open_followups") {
      const { data, error } = await supabase
        .from("crm_customer_followups")
        .select("id, customer_id, title, due_date, priority, status")
        .in("status", ["OPEN", "IN_PROGRESS"])
        .not("customer_id", "is", null)
        .order("due_date", { ascending: true, nullsFirst: false })
        .limit(500);
      if (error) throw error;
      return NextResponse.json({ followups: data || [] });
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
        .select("id, customer_id, customer_name_snapshot, customer_account_number, title, details, due_date, priority, status, created_by, created_by_name, created_by_email, created_at, updated_at, completed_at")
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

    if (action === "create_followup") {
      const title = typeof body.title === "string" ? body.title.trim() : "";
      const details = typeof body.details === "string" ? body.details.trim() : "";
      const dueDate = validDateOnly(body.due_date);
      const priority = String(body.priority || "NORMAL") as FollowUpPriority;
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
      });
      if (error) throw error;
      return NextResponse.json({ ok: true, followup: data }, { status: 201 });
    }

    throw new CrmRouteError("Unsupported CRM create action", 400);
  } catch (error) {
    return errorResponse(error);
  }
}
