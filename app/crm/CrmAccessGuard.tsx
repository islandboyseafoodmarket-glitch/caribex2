"use client";

import { useEffect, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { supabase } from "../../lib/supabaseClient";

export default function CrmAccessGuard({ children }: { children: ReactNode }) {
  const router = useRouter();
  const [authorized, setAuthorized] = useState(false);
  const [checking, setChecking] = useState(true);
  const [accessError, setAccessError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    let active = true;
    setChecking(true);
    setAccessError(null);

    const checkAccess = async () => {
      try {
        const { data: authData, error: authError } = await supabase.auth.getUser();
        if (authError) throw authError;
        const user = authData.user;
        if (!user) {
          router.replace("/login");
          return;
        }

        const { data: admin, error: adminError } = await supabase
          .from("administradores")
          .select("id")
          .eq("id", user.id)
          .maybeSingle();
        if (adminError) throw adminError;
        if (admin) {
          if (active) setAuthorized(true);
          return;
        }

        const { data: staff, error: staffError } = await supabase
          .from("personal")
          .select("id, permissions")
          .eq("id", user.id)
          .maybeSingle();
        if (staffError) throw staffError;
        if (staff) {
          const permissions = staff.permissions as { crm?: boolean } | null;
          if (permissions?.crm === false) {
            router.replace("/gestion-almacen");
            return;
          }
          if (active) setAuthorized(true);
          return;
        }
        router.replace("/login");
      } catch (error) {
        if (active) setAccessError(error instanceof Error ? error.message : "Unable to verify CRM access.");
      } finally {
        if (active) setChecking(false);
      }
    };

    void checkAccess();
    return () => { active = false; };
  }, [router, retry]);

  if (authorized) return <>{children}</>;

  return (
    <main style={{ minHeight: "100vh", display: "grid", placeItems: "center", padding: "2rem", background: "#f8fafc", color: "#334155" }}>
      <div style={{ maxWidth: 520, textAlign: "center" }}>
        {accessError ? (
          <>
            <h1 style={{ fontSize: "1.15rem" }}>CRM access could not be verified</h1>
            <p>{accessError}</p>
            <button type="button" className="pa-primary-btn" onClick={() => setRetry((value) => value + 1)}>Try again</button>
          </>
        ) : (
          <p role="status">{checking ? "Checking CRM access…" : "Redirecting to your workspace…"}</p>
        )}
      </div>
    </main>
  );
}
