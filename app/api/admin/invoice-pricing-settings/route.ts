import { NextResponse } from "next/server";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

const DEFAULTS = {
  handling_fee_percent: 15,
  business_cubic_foot_rate: 18,
  prepaid_cubic_foot_rate: 18,
  fragile_cubic_foot_rate: 25,
  consolidation_fee: 2.5,
};

function adminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Supabase server environment variables are missing");
  return createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } });
}

async function requireAdmin(request: Request, supabase: SupabaseClient) {
  const token = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (!token) throw new Error("Authentication is required");
  const { data, error } = await supabase.auth.getUser(token);
  if (error || !data.user) throw new Error("Invalid authentication token");
  const { data: admin } = await supabase.from("administradores").select("id").eq("id", data.user.id).maybeSingle();
  if (!admin) throw new Error("Administrator access is required");
  return data.user.id;
}

function responseError(error: unknown) {
  const message = error instanceof Error ? error.message : "Invoice pricing settings request failed";
  const status = /authentication|token/i.test(message) ? 401 : /administrator|required/i.test(message) ? 403 : 500;
  return NextResponse.json({ error: message }, { status });
}

export async function GET(request: Request) {
  try {
    const supabase = adminClient();
    await requireAdmin(request, supabase);
    const { data, error } = await supabase.from("invoice_pricing_settings").select("handling_fee_percent, business_cubic_foot_rate, prepaid_cubic_foot_rate, fragile_cubic_foot_rate, consolidation_fee, updated_at").eq("id", true).maybeSingle();
    if (error) throw error;
    return NextResponse.json({ settings: data || { ...DEFAULTS, updated_at: null } });
  } catch (error) {
    return responseError(error);
  }
}

export async function PATCH(request: Request) {
  try {
    const supabase = adminClient();
    const userId = await requireAdmin(request, supabase);
    const body = await request.json();
    const values = {
      handling_fee_percent: Number(body?.handling_fee_percent),
      business_cubic_foot_rate: Number(body?.business_cubic_foot_rate),
      prepaid_cubic_foot_rate: Number(body?.prepaid_cubic_foot_rate),
      fragile_cubic_foot_rate: Number(body?.fragile_cubic_foot_rate),
      consolidation_fee: Number(body?.consolidation_fee),
    };
    if (!Number.isFinite(values.handling_fee_percent) || values.handling_fee_percent < 0 || values.handling_fee_percent > 100) throw new Error("Handling fee must be between 0% and 100%");
    if (![values.business_cubic_foot_rate, values.prepaid_cubic_foot_rate, values.fragile_cubic_foot_rate].every((value) => Number.isFinite(value) && value > 0)) throw new Error("Cubic-foot rates must be greater than zero");
    if (!Number.isFinite(values.consolidation_fee) || values.consolidation_fee < 0) throw new Error("Consolidation fee cannot be negative");
    const { data, error } = await supabase.from("invoice_pricing_settings").upsert({ id: true, ...values, updated_at: new Date().toISOString(), updated_by: userId }).select("handling_fee_percent, business_cubic_foot_rate, prepaid_cubic_foot_rate, fragile_cubic_foot_rate, consolidation_fee, updated_at").single();
    if (error) throw error;
    return NextResponse.json({ settings: data });
  } catch (error) {
    return responseError(error);
  }
}
