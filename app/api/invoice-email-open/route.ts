import { createClient } from "@supabase/supabase-js";
import { hashInvoiceEmailOpenToken } from "@/lib/invoice-email-open";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const TRANSPARENT_GIF = Buffer.from("R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==", "base64");

function pixelResponse() {
  return new Response(TRANSPARENT_GIF, {
    status: 200,
    headers: {
      "Content-Type": "image/gif",
      "Content-Length": String(TRANSPARENT_GIF.length),
      "Cache-Control": "private, no-store, no-cache, must-revalidate, max-age=0",
      Pragma: "no-cache",
      "X-Content-Type-Options": "nosniff",
      "X-Robots-Tag": "noindex, nofollow",
    },
  });
}

export async function GET(request: Request) {
  try {
    const token = new URL(request.url).searchParams.get("token") || "";
    const tokenHash = hashInvoiceEmailOpenToken(token);
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!tokenHash || !url || !serviceKey) return pixelResponse();

    const supabase = createClient(url, serviceKey, { auth: { autoRefreshToken: false, persistSession: false } });
    const { data: tracking, error: trackingError } = await supabase
      .from("invoice_email_open_tracking")
      .select("id, invoice_ids, opened_at")
      .eq("token_hash", tokenHash)
      .maybeSingle();
    if (trackingError) throw trackingError;

    if (tracking && Array.isArray(tracking.invoice_ids) && tracking.invoice_ids.length > 0) {
      const openedAt = tracking.opened_at || new Date().toISOString();
      if (!tracking.opened_at) {
        const { error } = await supabase
          .from("invoice_email_open_tracking")
          .update({ opened_at: openedAt })
          .eq("id", tracking.id)
          .is("opened_at", null);
        if (error) throw error;
      }

      const { error: invoiceError } = await supabase
        .from("paquetes_registro")
        .update({ invoice_email_opened_at: openedAt })
        .in("id", tracking.invoice_ids)
        .is("invoice_email_opened_at", null);
      if (invoiceError) throw invoiceError;
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown tracking error";
    console.error("Invoice email open tracking failed:", message);
  }

  return pixelResponse();
}
