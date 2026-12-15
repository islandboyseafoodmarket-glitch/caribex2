import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";

export const dynamic = "force-dynamic";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function adminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Supabase server environment variables are missing");
  return createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } });
}

function missingTrackingColumn(error: { message?: string } | null) {
  return Boolean(error?.message && /invoice_viewed_at|column .* does not exist|schema cache/i.test(error.message));
}

export async function POST(request: Request) {
  try {
    const token = request.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1]?.trim();
    if (!token) return NextResponse.json({ error: "Authentication required" }, { status: 401 });

    const supabase = adminClient();
    const { data: authData, error: authError } = await supabase.auth.getUser(token);
    const email = authData.user?.email?.trim().toLowerCase();
    if (authError || !authData.user || !email) return NextResponse.json({ error: "Invalid customer session" }, { status: 401 });

    let body: Record<string, unknown>;
    try {
      const parsed = await request.json();
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Invalid body");
      body = parsed as Record<string, unknown>;
    } catch {
      return NextResponse.json({ error: "A valid JSON body is required" }, { status: 400 });
    }
    const invoiceId = typeof body.invoice_id === "string" ? body.invoice_id.trim() : "";
    if (!UUID_PATTERN.test(invoiceId)) return NextResponse.json({ error: "A valid invoice ID is required" }, { status: 400 });

    const { data: customer, error: customerError } = await supabase
      .from("numero_cliente")
      .select("id")
      .eq("email", email)
      .maybeSingle();
    if (customerError) throw customerError;
    if (!customer) return NextResponse.json({ error: "Customer profile not found" }, { status: 404 });

    const { data: invoice, error: invoiceError } = await supabase
      .from("paquetes_registro")
      .select("id, numero_cliente_id, billing_total")
      .eq("id", invoiceId)
      .maybeSingle();
    if (invoiceError) throw invoiceError;
    if (!invoice || invoice.numero_cliente_id !== customer.id || invoice.billing_total == null) {
      return NextResponse.json({ error: "Invoice not found for this customer" }, { status: 404 });
    }

    const { data: currentView, error: viewError } = await supabase
      .from("paquetes_registro")
      .select("invoice_viewed_at")
      .eq("id", invoiceId)
      .maybeSingle();
    if (viewError && missingTrackingColumn(viewError)) {
      return NextResponse.json({ ok: true, tracking_enabled: false, viewed_at: null });
    }
    if (viewError) throw viewError;
    if (currentView?.invoice_viewed_at) {
      return NextResponse.json({ ok: true, tracking_enabled: true, viewed_at: currentView.invoice_viewed_at });
    }

    const viewedAt = new Date().toISOString();
    const { error: updateError } = await supabase
      .from("paquetes_registro")
      .update({ invoice_viewed_at: viewedAt })
      .eq("id", invoiceId)
      .is("invoice_viewed_at", null);
    if (updateError && missingTrackingColumn(updateError)) {
      return NextResponse.json({ ok: true, tracking_enabled: false, viewed_at: null });
    }
    if (updateError) throw updateError;

    const { data: savedView, error: savedError } = await supabase
      .from("paquetes_registro")
      .select("invoice_viewed_at")
      .eq("id", invoiceId)
      .maybeSingle();
    if (savedError) throw savedError;
    return NextResponse.json({ ok: true, tracking_enabled: true, viewed_at: savedView?.invoice_viewed_at || viewedAt });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not record invoice view";
    console.error("Customer invoice view tracking failed:", message);
    return NextResponse.json({ error: message.includes("Supabase") ? "Invoice view tracking is temporarily unavailable" : message }, { status: 500 });
  }
}
