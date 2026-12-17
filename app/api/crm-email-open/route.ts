import { createClient } from "@supabase/supabase-js";
import { hashCrmEmailOpenToken } from "@/lib/crm-email-open";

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
    const tokenHash = hashCrmEmailOpenToken(token);
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!tokenHash || !url || !serviceKey) return pixelResponse();

    const supabase = createClient(url, serviceKey, { auth: { autoRefreshToken: false, persistSession: false } });
    const { error } = await supabase.rpc("crm_record_customer_message_open", {
      p_open_token_hash: tokenHash,
    });
    if (error) throw error;
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown CRM tracking error";
    console.error("CRM email open tracking failed:", message);
  }

  return pixelResponse();
}
