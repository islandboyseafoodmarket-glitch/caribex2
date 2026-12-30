import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { InvoiceDisplayError, loadInvoiceDisplayGroup } from "@/lib/invoice-display-server";
import type { InvoiceDisplayItem, InvoiceDisplaySummary } from "@/lib/invoice-display";

export const dynamic = "force-dynamic";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(request: Request) {
  try {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    const token = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "").trim();
    if (!url || !key || !token) return NextResponse.json({ error: "Authentication is required" }, { status: 401 });
    const supabase = createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } });
    const { data: auth, error: authError } = await supabase.auth.getUser(token);
    if (authError || !auth.user) return NextResponse.json({ error: "Invalid authentication token" }, { status: 401 });
    const [admin, staff] = await Promise.all([
      supabase.from("administradores").select("id").eq("id", auth.user.id).maybeSingle(),
      supabase.from("personal").select("id").eq("id", auth.user.id).maybeSingle(),
    ]);
    if (admin.error || staff.error) throw admin.error || staff.error;
    if (!admin.data && !staff.data) return NextResponse.json({ error: "Admin or Staff access is required" }, { status: 403 });
    const params = new URL(request.url).searchParams;
    const ids = Array.from(new Set(String(params.get("invoice_ids") || params.get("invoice_id") || "").split(",").filter(Boolean)));
    if (!ids.length || ids.length > 100 || ids.some(id => !uuid.test(id))) return NextResponse.json({ error: "Supply between 1 and 100 valid invoice IDs" }, { status: 400 });
    const summaries: Record<string, InvoiceDisplaySummary> = {};
    const invoiceItems: Record<string, InvoiceDisplayItem[]> = {};
    // Bounded parallelism; each loader paginates member lookups internally.
    for (let offset = 0; offset < ids.length; offset += 4) {
      await Promise.all(ids.slice(offset, offset + 4).map(async id => {
        const { summary, items } = await loadInvoiceDisplayGroup(supabase, id);
        summaries[id] = summary;
        invoiceItems[id] = items;
      }));
    }
    return NextResponse.json({ summaries, invoiceItems }, { headers: { "Cache-Control": "no-store" } });
  } catch (error: any) {
    if (error instanceof InvoiceDisplayError) return NextResponse.json({ error: error.message, code: error.code }, { status: error.status });
    const message = String(error?.message || "");
    if (/42P01|42703|42883|PGRST20[245]/.test(String(error?.code || "")) || /invoice_group|billing_calculation_version|handling_enabled|migration/i.test(message)) {
      return NextResponse.json({ error: "The invoice billing integration migration is required", code: "INVOICE_BILLING_MIGRATION_REQUIRED" }, { status: 503 });
    }
    return NextResponse.json({ error: "Invoice summaries could not be verified" }, { status: 500 });
  }
}
