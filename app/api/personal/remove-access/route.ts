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

    const { error: sessionError } = await supabaseAdmin
      .from("scanner_active_sessions")
      .update({ revoked_at: new Date().toISOString(), updated_at: new Date().toISOString() })
      .eq("user_id", id)
      .is("revoked_at", null);
    if (sessionError) return NextResponse.json({ error: sessionError.message }, { status: 400 });

    const { error } = await supabaseAdmin
      .from("personal")
      .delete()
      .eq("id", id);

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }

    return NextResponse.json({ ok: true }, { status: 200 });
  } catch (err: any) {
    return authErrorResponse(err);
  }
}
