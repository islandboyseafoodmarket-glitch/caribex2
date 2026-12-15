"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Monitor, PackageOpen, RefreshCw } from "lucide-react";
import { supabase } from "../../lib/supabaseClient";
import { formatPortName } from "../../lib/port-format";
import { formatStaffDateTime } from "../../lib/staff-date-format";

type DisplayPackage = {
  id: string;
  tracking: string;
  kind: string;
  dimensions: string | null;
  status: string;
  stage: "FLORIDA" | "WAITING_CONTAINER" | "ON_CONTAINER" | "ROATAN_PICKUP" | "PICKED_UP" | "OTHER";
  container_labels: string[];
  last_scan_at: string | null;
  earlier: boolean;
};

type DisplayData = {
  customer_id: string | null;
  updated_at: string | null;
  customer: { id: string; name: string; account_number: number | null; port: string | null } | null;
  packages: DisplayPackage[];
  earlier_packages: DisplayPackage[];
  counts: { total: number; florida: number; waitingContainer: number; onContainer: number; roatanPickup: number; pickedUp: number; earlierContainers: number };
};

const EMPTY_COUNTS = { total: 0, florida: 0, waitingContainer: 0, onContainer: 0, roatanPickup: 0, pickedUp: 0, earlierContainers: 0 };

function displayDate(value: string | null) {
  if (!value) return "Date not recorded";
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? formatStaffDateTime(date) : "Date not recorded";
}

function stageLabel(stage: DisplayPackage["stage"]) {
  if (stage === "FLORIDA") return "Received in Florida";
  if (stage === "WAITING_CONTAINER") return "Checked in · waiting for a container";
  if (stage === "ON_CONTAINER") return "On a container";
  if (stage === "ROATAN_PICKUP") return "Roatán · waiting for pickup";
  if (stage === "PICKED_UP") return "Picked up";
  return "Status not classified";
}

export default function CustomerScreenPage() {
  const router = useRouter();
  const [display, setDisplay] = useState<DisplayData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [lastUpdated, setLastUpdated] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const { data: authData, error: authError } = await supabase.auth.getSession();
      const token = authData.session?.access_token;
      if (authError || !token) {
        router.replace("/login");
        return;
      }
      const response = await fetch("/api/admin/customer-display", {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || "Customer display is temporarily unavailable.");
      setDisplay(body as DisplayData);
      setLastUpdated(new Date().toISOString());
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Customer display is temporarily unavailable.");
    } finally {
      setLoading(false);
    }
  }, [router]);

  useEffect(() => {
    void refresh();
    const interval = window.setInterval(() => void refresh(), 5000);
    return () => window.clearInterval(interval);
  }, [refresh]);

  const counts = display?.counts || EMPTY_COUNTS;
  const earlierGroups = useMemo(() => {
    const groups = new Map<string, DisplayPackage[]>();
    for (const item of display?.earlier_packages || []) {
      const key = item.container_labels.join(", ") || "Earlier shipments";
      groups.set(key, [...(groups.get(key) || []), item]);
    }
    return Array.from(groups.entries());
  }, [display?.earlier_packages]);

  return <main className="customer-tv-screen">
    <header className="customer-tv-header">
      <div className="customer-tv-brand"><img src="/imagenes/logo-pages.png" alt="Caribex Logistics Group" /><div><strong>CARIBEX</strong><span>Customer package display</span></div></div>
      <div className="customer-tv-header-actions"><span className="customer-tv-live"><i aria-hidden="true" /> Live display</span><span className="customer-tv-sync">{lastUpdated ? `Updated ${displayDate(lastUpdated)}` : "Connecting…"}</span><button type="button" onClick={() => void refresh()} aria-label="Refresh TV display"><RefreshCw size={17} /></button></div>
    </header>

    {error && <div className="customer-tv-error" role="alert">{error}</div>}
    {loading && !display && <div className="customer-tv-empty" role="status"><Monitor size={40} /><strong>Loading customer display…</strong></div>}
    {!loading && !error && !display?.customer && <div className="customer-tv-empty"><Monitor size={44} /><strong>No customer is on TV</strong><span>Select a customer in CRM or Client 360 and press “Not on TV” to display them here.</span></div>}

    {display?.customer && <>
      <section className="customer-tv-customer">
        <div><span className="customer-tv-eyebrow">CUSTOMER</span><h1>{display.customer.name}</h1><p>Account #{display.customer.account_number ?? "—"} <span>·</span> {formatPortName(display.customer.port, "Location not recorded")}</p></div>
        <span className="customer-tv-current"><Monitor size={17} /> On TV</span>
      </section>

      <section className="customer-tv-counts" aria-label="Package counts">
        <article className="customer-tv-count is-total"><small>Total packages</small><strong>{counts.total}</strong></article>
        <article><small>Received in Florida</small><strong>{counts.florida}</strong></article>
        <article><small>Checked in · waiting for a container</small><strong>{counts.waitingContainer}</strong></article>
        <article><small>On a container</small><strong>{counts.onContainer}</strong></article>
        <article><small>Roatán · waiting for pickup</small><strong>{counts.roatanPickup}</strong></article>
        <article><small>Picked up</small><strong>{counts.pickedUp}</strong></article>
      </section>

      <section className="customer-tv-panel">
        <div className="customer-tv-panel-heading"><div><h2><PackageOpen size={21} /> Current packages</h2><p>Tracking, package size, current status, and most recent scan or container load.</p></div><span>{display.packages.length} package{display.packages.length === 1 ? "" : "s"}</span></div>
        {display.packages.length ? <div className="customer-tv-package-grid">{display.packages.map((item) => <article className="customer-tv-package-card" key={item.id}>
          <div className="customer-tv-package-top"><strong>{item.tracking}</strong><span>{item.kind}</span></div>
          <div className="customer-tv-package-size">{item.dimensions || "Size not recorded"}</div>
          <div className={`customer-tv-package-status is-${item.stage.toLowerCase()}`}>{stageLabel(item.stage)}</div>
          {item.container_labels.length > 0 && <div className="customer-tv-package-container">Container: {item.container_labels.join(", ")}</div>}
          <div className="customer-tv-package-date">{item.stage === "ON_CONTAINER" ? "Loaded / last scan" : "Last scan"}: {displayDate(item.last_scan_at)}</div>
        </article>)}</div> : <p className="customer-tv-panel-empty">No current packages.</p>}
      </section>

      <section className="customer-tv-panel customer-tv-earlier-panel">
        <div className="customer-tv-panel-heading"><div><h2>Earlier containers</h2><p>Previously picked-up shipments grouped by container.</p></div><span>{counts.earlierContainers} earlier container{counts.earlierContainers === 1 ? "" : "s"}</span></div>
        {earlierGroups.length ? <div className="customer-tv-earlier-list">{earlierGroups.map(([container, items]) => <article className="customer-tv-earlier-group" key={container}><h3>{container}</h3><div className="customer-tv-earlier-items">{items.map((item) => <div key={item.id}><strong>{item.tracking}</strong><span>{item.kind} · {item.dimensions || "Size not recorded"}</span><small>Picked up · {displayDate(item.last_scan_at)}</small></div>)}</div></article>)}</div> : <p className="customer-tv-panel-empty">No earlier container history.</p>}
      </section>
    </>}
  </main>;
}
