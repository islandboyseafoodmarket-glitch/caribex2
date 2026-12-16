"use client";

import { useCallback, useEffect, useState } from "react";
import { ExternalLink, Monitor } from "lucide-react";
import { supabase } from "../lib/supabaseClient";

type QueueSummary = {
  active_customer_ids?: string[];
  waiting_customer_ids?: string[];
  waiting_count?: number;
  error?: string;
};

export default function CustomerScreenToggle({ customerId }: { customerId: string }) {
  const [activeCustomerIds, setActiveCustomerIds] = useState<string[]>([]);
  const [waitingCustomerIds, setWaitingCustomerIds] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const applyQueueSummary = (summary: QueueSummary) => {
    setActiveCustomerIds(Array.isArray(summary.active_customer_ids) ? summary.active_customer_ids : []);
    setWaitingCustomerIds(Array.isArray(summary.waiting_customer_ids) ? summary.waiting_customer_ids : []);
  };

  const readState = useCallback(async () => {
    try {
      const { data, error: authError } = await supabase.auth.getSession();
      const token = data.session?.access_token;
      if (authError || !token) throw new Error("Sign in again to check the TV screen.");
      const response = await fetch("/api/admin/customer-display?view=queue", {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      });
      const payload = await response.json().catch(() => ({})) as QueueSummary;
      if (!response.ok) throw new Error(payload.error || "TV screen status could not be checked.");
      applyQueueSummary(payload);
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "TV screen status could not be checked.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void readState();
    const interval = window.setInterval(() => void readState(), 10000);
    return () => window.clearInterval(interval);
  }, [readState]);

  const isOnTv = activeCustomerIds.includes(customerId);
  const waitingIndex = waitingCustomerIds.indexOf(customerId);
  const isWaiting = waitingIndex >= 0;
  const isQueued = isOnTv || isWaiting;

  const toggle = async () => {
    if (busy || loading || !customerId) return;
    setBusy(true);
    setError(null);
    try {
      const { data, error: authError } = await supabase.auth.getSession();
      const token = data.session?.access_token;
      if (authError || !token) throw new Error("Sign in again to change the TV screen.");
      const response = await fetch("/api/admin/customer-display", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ action: isQueued ? "remove" : "add", customer_id: customerId }),
      });
      const payload = await response.json().catch(() => ({})) as QueueSummary;
      if (!response.ok) throw new Error(payload.error || "TV screen could not be updated.");
      applyQueueSummary(payload);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "TV screen could not be updated.");
    } finally {
      setBusy(false);
    }
  };

  const buttonText = loading
    ? "Checking TV…"
    : busy
      ? "Updating…"
      : error
        ? "TV unavailable"
        : isOnTv
          ? "On TV"
          : isWaiting
            ? `Waiting${waitingIndex >= 0 ? ` · #${waitingIndex + 1}` : ""}`
            : "Not on TV";

  return (
    <div className="crm-tv-control">
      <button
        type="button"
        className={`crm-tv-toggle${isOnTv ? " is-active" : isWaiting ? " is-waiting" : ""}`}
        aria-pressed={isQueued}
        title={isOnTv ? "This customer is active on TV. Click to remove them from the TV list." : isWaiting ? `This customer is waiting at position ${waitingIndex + 1} on the TV list. Click to remove them from the TV list.` : "This customer is not on TV. Click to add them to the TV list."}
        onClick={() => void toggle()}
        disabled={loading || busy || Boolean(error)}
      >
        <Monitor size={15} />
        {buttonText}
      </button>
      <a className="crm-tv-open-link" href="/customer-screen" target="_blank" rel="noreferrer" title="Open the customer TV display">
        <ExternalLink size={13} /> Open TV screen
      </a>
      {error && <span className="crm-tv-status-error" role="status">TV status unavailable</span>}
    </div>
  );
}
