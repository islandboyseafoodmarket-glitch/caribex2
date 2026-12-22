import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";

export const dynamic = "force-dynamic";

function adminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Supabase server environment variables are missing");
  return createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } });
}

export async function GET(request: Request) {
  try {
    const authorization = request.headers.get("authorization") || "";
    const token = authorization.startsWith("Bearer ") ? authorization.slice(7).trim() : "";
    if (!token) return NextResponse.json({ error: "Authentication required" }, { status: 401 });

    const supabase = adminClient();
    const { data: userData, error: userError } = await supabase.auth.getUser(token);
    const userId = userData.user?.id;
    if (userError || !userId) return NextResponse.json({ error: "Invalid session" }, { status: 401 });

    const { data: customer, error: customerError } = await supabase
      .from("numero_cliente")
      .select("id")
      .eq("auth_user_id", userId)
      .maybeSingle();
    if (customerError) throw customerError;
    if (!customer) return NextResponse.json({ error: "Customer profile not found" }, { status: 404 });

    return NextResponse.json({ ok: true }, { headers: { "Cache-Control": "private, no-store" } });
  } catch {
    return NextResponse.json({ error: "Could not verify customer session" }, { status: 500 });
  }
}
