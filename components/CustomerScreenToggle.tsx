"use client";

import { useCallback, useEffect, useState } from "react";
import { ExternalLink, Monitor } from "lucide-react";
import { supabase } from "../lib/supabaseClient";

type DisplayStateResponse = { customer_id?: string | null; error?: string };

export default function CustomerScreenToggle({ customerId }: { customerId: string }) {
  const [activeCustomerId, setActiveCustomerId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const readState = useCallback(async () => {
    try {
      const { data, error: authError } = await supabase.auth.getSession();
      const token = data.session?.access_token;
      if (authError || !token) throw new Error("Sign in again to check the TV screen.");
      const response = await fetch("/api/admin/customer-display", {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      });
      const payload = await response.json().catch(() => ({})) as DisplayStateResponse;
      if (!response.ok) throw new Error(payload.error || "TV screen status could not be checked.");
      setActiveCustomerId(payload.customer_id || null);
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "TV screen status could not be checked.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void readState();
    const interval = window.setInterval(() => void readState(), 7000);
    return () => window.clearInterval(interval);
  }, [readState]);

  const isOnTv = activeCustomerId === customerId;
  const toggle = async () => {
    if (busy || loading || !customerId) return;
    setBusy(true);
    setError(null);
    try {
      const { data, error: authError } = await supabase.auth.getSession();
      const token = data.session?.access_token;
      if (authError || !token) throw new Error("Sign in again to change the TV screen.");
      const nextCustomerId = isOnTv ? null : customerId;
      const response = await fetch("/api/admin/customer-display", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ customer_id: nextCustomerId }),
      });
      const payload = await response.json().catch(() => ({})) as DisplayStateResponse;
      if (!response.ok) throw new Error(payload.error || "TV screen could not be updated.");
      setActiveCustomerId(payload.customer_id || null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "TV screen could not be updated.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="crm-tv-control">
      <button
        type="button"
        className={`crm-tv-toggle${isOnTv ? " is-active" : ""}`}
        aria-pressed={isOnTv}
        title={isOnTv ? "This customer is on the screen. Click to clear the TV." : "This customer is not on the screen. Click to put them on TV."}
        onClick={() => void toggle()}
        disabled={loading || busy || Boolean(error)}
      >
        <Monitor size={15} />
        {loading ? "Checking TV…" : busy ? "Updating…" : error ? "TV unavailable" : isOnTv ? "On TV" : "Not on TV"}
      </button>
      <a className="crm-tv-open-link" href="/customer-screen" target="_blank" rel="noreferrer" title="Open the customer TV display">
        <ExternalLink size={13} /> Open TV screen
      </a>
      {error && <span className="crm-tv-status-error" role="status">TV status unavailable</span>}
    </div>
  );
}
