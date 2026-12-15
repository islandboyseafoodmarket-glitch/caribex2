import { NextResponse } from "next/server";
import { createAdminClient, authErrorResponse, requireAdmin } from "../../../../lib/scanner-api";

export async function POST(request: Request) {
  try {
    const supabaseAdmin = createAdminClient();
    await requireAdmin(request, supabaseAdmin);
    const { email, nombre, password, permissions } = await request.json();

    if (!email || !nombre || !password) {
      return NextResponse.json(
        { error: "Faltan campos requeridos" },
        { status: 400 },
      );
    }

    // 1. Crear usuario en Supabase Auth
    const { data: userData, error: authError } =
      await supabaseAdmin.auth.admin.createUser({
        email,
        password,
        email_confirm: true,
      });

    if (authError || !userData?.user) {
      console.error("Supabase Auth error:", authError);
      return NextResponse.json(
        { error: authError?.message || "No se pudo crear el usuario" },
        { status: 400 },
      );
    }

    const userId = userData.user.id;

    // 2. Insertar en tabla personal (vínculo con rol y nombre)
    const { error: insertError } = await supabaseAdmin
      .from("personal")
      .insert({
        id: userId,
        nombre,
        rol: "personal",
        permissions: permissions && typeof permissions === "object" ? permissions : {
          shipment_workflow: true,
          workflow_receiving: true,
          workflow_check_in: true,
          workflow_container_unloading: true,
          workflow_client_pickup: true,
          admin_customer_lookup: true,
          customer_notes_read: false,
          admin_send_to_ferry: true,
          admin_update_ferry_booking: false,
          shipment_add_operational_fee: true,
          shipment_edit_billing: false,
          shipment_reassign_customer: false,
          shipment_delete_or_archive: false,
          client360: true,
          invoices: true,
          invoice_edit: false,
          ferry_manifests: false,
        },
      });

    if (insertError) {
      return NextResponse.json(
        { error: insertError.message },
        { status: 400 },
      );
    }

    return NextResponse.json({ ok: true }, { status: 200 });
  } catch (err: any) {
    return authErrorResponse(err);
  }
}
