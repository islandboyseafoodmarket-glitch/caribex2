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

function hasRecentPasswordAuthentication(token: string) {
  try {
    const encodedPayload = token.split(".")[1];
    if (!encodedPayload) return false;
    const claims = JSON.parse(Buffer.from(encodedPayload, "base64url").toString("utf8"));
    const authTime = Number(claims.auth_time);
    const ageSeconds = Date.now() / 1000 - authTime;
    const includesPasswordFactor = Array.isArray(claims.amr)
      && claims.amr.some((factor: { method?: unknown }) => factor?.method === "password");
    return includesPasswordFactor && Number.isFinite(authTime) && ageSeconds >= -60 && ageSeconds <= 600;
  } catch {
    return false;
  }
}

function isMissingViewedColumn(error: { message?: string } | null) {
  return Boolean(error?.message && /invoice_viewed_at|column .* does not exist|schema cache/i.test(error.message));
}

export async function POST(request: Request) {
  try {
    const token = request.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1]?.trim();
    if (!token) return NextResponse.json({ error: "Authentication is required" }, { status: 401 });

    const supabase = adminClient();
    const { data: authData, error: authError } = await supabase.auth.getUser(token);
    if (authError || !authData.user) return NextResponse.json({ error: "Authentication is required" }, { status: 401 });

    const { data: admin, error: adminError } = await supabase
      .from("administradores")
      .select("id")
      .eq("id", authData.user.id)
      .maybeSingle();
    if (adminError) throw adminError;
    if (!admin) return NextResponse.json({ error: "Only an administrator can delete an invoice" }, { status: 403 });
    if (!hasRecentPasswordAuthentication(token)) {
      return NextResponse.json({ error: "Re-enter your administrator password before deleting an invoice" }, { status: 401 });
    }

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

    const { data: invoice, error: invoiceError } = await supabase
      .from("paquetes_registro")
      .select("id, billing_total, invoice_status")
      .eq("id", invoiceId)
      .maybeSingle();
    if (invoiceError) throw invoiceError;
    if (!invoice) return NextResponse.json({ error: "Invoice not found" }, { status: 404 });
    if (invoice.billing_total == null) return NextResponse.json({ error: "This shipment has no active invoice to delete" }, { status: 409 });

    const { data: paymentEntries, error: paymentError } = await supabase
      .from("invoice_payment_entries")
      .select("id")
      .eq("invoice_id", invoiceId)
      .limit(1);
    if (paymentError) throw paymentError;
    if (paymentEntries?.length || String(invoice.invoice_status || "").toUpperCase() === "PAID") {
      return NextResponse.json({ error: "This invoice has payment history and cannot be deleted. Use the protected payment-reversal workflow instead." }, { status: 409 });
    }

    const fieldsToClear = {
      billing_subtotal: null,
      billing_tax: null,
      billing_total: null,
      invoice_status: null,
      approval_status: null,
      invoice_number: null,
      invoice_sent_at: null,
      payment_method: null,
      payment_reference: null,
      payment_notes: null,
      payment_date: null,
      customer_invoice_note: null,
    };
    let { error: updateError } = await supabase
      .from("paquetes_registro")
      .update({ ...fieldsToClear, invoice_viewed_at: null })
      .eq("id", invoiceId);

    // Keep this action usable before the view-tracking migration is applied.
    if (updateError && isMissingViewedColumn(updateError)) {
      const fallback = await supabase.from("paquetes_registro").update(fieldsToClear).eq("id", invoiceId);
      updateError = fallback.error;
    }
    if (updateError) throw updateError;

    return NextResponse.json({ ok: true, invoice_id: invoiceId });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Invoice deletion failed";
    console.error("Admin invoice deletion failed:", message);
    return NextResponse.json({ error: message.includes("Supabase") ? "Invoice deletion is temporarily unavailable" : message }, { status: 500 });
  }
}
