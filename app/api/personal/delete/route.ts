import { NextResponse } from "next/server";
import { createAdminClient, authErrorResponse, requireAdmin } from "../../../../lib/scanner-api";

export async function POST(request: Request) {
  try {
    const supabaseAdmin = createAdminClient();
    await requireAdmin(request, supabaseAdmin);
    const { id } = await request.json();

    if (!id) {
      return NextResponse.json(
        { error: "Falta el id del usuario" },
        { status: 400 },
      );
    }

    // 1. Borrar de tabla personal (si existe)
    const { error: personalError } = await supabaseAdmin
      .from("personal")
      .delete()
      .eq("id", id);

    if (personalError) {
      return NextResponse.json(
        { error: personalError.message },
        { status: 400 },
      );
    }

    // 2. Borrar del sistema de Auth
    const { error: authError } = await supabaseAdmin.auth.admin.deleteUser(id);

    if (authError) {
      return NextResponse.json(
        { error: authError.message },
        { status: 400 },
      );
    }

    return NextResponse.json({ ok: true }, { status: 200 });
  } catch (err: any) {
    return authErrorResponse(err);
  }
}
