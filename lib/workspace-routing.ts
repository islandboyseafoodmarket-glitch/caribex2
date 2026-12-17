import { supabase } from "./supabaseClient";

export type WorkspaceRoute = "/panel-admin" | "/gestion-almacen" | "/login";

export async function resolveOperationsWorkspaceRoute(): Promise<WorkspaceRoute> {
  const { data: authData, error: authError } = await supabase.auth.getUser();
  if (authError || !authData.user) return "/login";

  const { data: admin, error: adminError } = await supabase
    .from("administradores")
    .select("id")
    .eq("id", authData.user.id)
    .maybeSingle();
  if (adminError) return "/login";
  if (admin) return "/panel-admin";

  return "/gestion-almacen";
}
