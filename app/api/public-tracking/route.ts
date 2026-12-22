import { createHmac } from "crypto";
import { NextResponse } from "next/server";
import { applyShipmentVisibility } from "@/lib/shipment-visibility";
import { checkRateLimit, createAdminClient, normalizeEmail, rateLimitResponse } from "@/lib/scanner-api";
import { readWorkplaceJson } from "@/lib/workplace-rate-limit";

export const dynamic = "force-dynamic";

const PAGE_SIZE = 500;
const SHIPMENT_FIELDS = "id, tracking, nombre_paqueteria, tipo_paquete, estado, hora_fecha, contenido, registro";

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await readWorkplaceJson(request);
  } catch {
    return NextResponse.json({ error: "A valid request body is required" }, { status: 400, headers: { "Cache-Control": "no-store" } });
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "A valid request body is required" }, { status: 400, headers: { "Cache-Control": "no-store" } });
  }

  const input = body as Record<string, unknown>;
  const clientNumber = typeof input.clientNumber === "string" ? input.clientNumber.trim() : "";
  const email = normalizeEmail(input.email);
  if (!clientNumber || clientNumber.length > 40 || !/^[A-Za-z0-9-]+$/.test(clientNumber) || !email || email.length > 254) {
    return NextResponse.json({ error: "Enter a valid account number and email" }, { status: 400, headers: { "Cache-Control": "no-store" } });
  }

  const rateLimitSecret = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!rateLimitSecret) {
    return NextResponse.json({ error: "Tracking is temporarily unavailable" }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
  const emailKey = createHmac("sha256", rateLimitSecret).update(`public-tracking:v1:${email}`).digest("hex");
  const rateLimit = checkRateLimit(`public-tracking:${emailKey}`, 30, 15 * 60 * 1000);
  if (!rateLimit.allowed) return rateLimitResponse(rateLimit.retryAfterSeconds);

  try {
    const supabase = createAdminClient();
    const { data: customer, error: customerError } = await supabase
      .from("numero_cliente")
      .select("id, email")
      .eq("numero_cliente", clientNumber)
      .maybeSingle();
    if (customerError) throw customerError;
    if (!customer || normalizeEmail(customer.email) !== email) {
      return NextResponse.json({ found: false }, { headers: { "Cache-Control": "private, no-store" } });
    }

    const shipments: unknown[] = [];
    for (let offset = 0; ; offset += PAGE_SIZE) {
      const { data, error } = await applyShipmentVisibility(
        supabase.from("paquetes_registro")
          .select(SHIPMENT_FIELDS)
          .eq("numero_cliente_id", customer.id)
          .order("hora_fecha", { ascending: false }),
      ).range(offset, offset + PAGE_SIZE - 1);
      if (error) throw error;
      shipments.push(...(data || []));
      if (!data || data.length < PAGE_SIZE) break;
    }

    return NextResponse.json({ found: true, shipments }, { headers: { "Cache-Control": "private, no-store" } });
  } catch {
    return NextResponse.json({ error: "Tracking is temporarily unavailable" }, { status: 500, headers: { "Cache-Control": "no-store" } });
  }
}
