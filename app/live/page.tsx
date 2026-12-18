"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CheckCircle2, CircleDot, Maximize2, RefreshCw, Wifi, WifiOff } from "lucide-react";
import { useRouter } from "next/navigation";
import { supabase } from "../../lib/supabaseClient";
import { formatPortName } from "../../lib/port-format";
import { formatStaffDateTime } from "../../lib/staff-date-format";
import { physicalShipments } from "../../lib/physical-shipment-visibility";
import { normalizeWorkflowKey } from "../../lib/scanner-workflow-stage";

type Shipment = {
  id: string;
  tracking: string | null;
  nombre_paqueteria: string | null;
  tipo_paquete: string | null;
  contenido: string | null;
  estado: string | null;
  hora_fecha: string | null;
  fecha_descargado: string | null;
  numero_cliente_id: string | null;
  customer: { numero_cliente: number; nombre: string; puerto: string | null } | null;
};
type Container = { id: string; codigo: string; descripcion: string | null; creado_en: string | null; shipments: Shipment[] };

function isUnloaded(shipment: Shipment) {
  return normalizeWorkflowKey(shipment.estado) === "UNLOADED" || Boolean(shipment.fecha_descargado);
}
function safeDate(value: string | null) {
  return value ? formatStaffDateTime(value) : "Not recorded";
}

export default function ContainerUnloadingPage() {
  const router = useRouter();
  const [containers, setContainers] = useState<Container[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [filter, setFilter] = useState("");
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [lastUpdated, setLastUpdated] = useState<string | null>(null);
  const [live, setLive] = useState(false);
  const previousPendingRef = useRef<number | null>(null);
  const alertAudioRef = useRef<AudioContext | null>(null);
  const refreshInFlightRef = useRef<Promise<void> | null>(null);
  const refreshQueuedRef = useRef(false);
  const refreshTimerRef = useRef<number | null>(null);

  const refresh = useCallback(async (silent = false) => {
    if (refreshInFlightRef.current) {
      refreshQueuedRef.current = true;
      return refreshInFlightRef.current;
    }
    if (silent) setRefreshing(true); else setLoading(true);
    const request = (async () => {
      try {
        const { data } = await supabase.auth.getSession();
        const token = data.session?.access_token;
        if (!token) { router.replace("/login"); return; }
        const response = await fetch("/api/admin/containers", { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" });
        const body = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(body.error || "Could not load container unloading data.");
        const rawContainers = Array.isArray(body.containers) ? body.containers as Container[] : [];
        const next = rawContainers
          .map((container) => ({ ...container, shipments: physicalShipments(container.shipments) }))
          .filter((container) => container.shipments.length > 0);
        setContainers(next);
        setSelectedId((current) => next.some((container) => container.id === current) ? current : next[0]?.id || "");
        setLastUpdated(new Date().toISOString());
        setError("");
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : "Could not load container unloading data.");
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    })();
    refreshInFlightRef.current = request;
    try {
      await request;
    } finally {
      refreshInFlightRef.current = null;
      if (refreshQueuedRef.current) {
        refreshQueuedRef.current = false;
        void refresh(true);
      }
    }
  }, [router]);

  const scheduleRefresh = useCallback(() => {
    if (refreshTimerRef.current !== null) return;
    refreshTimerRef.current = window.setTimeout(() => {
      refreshTimerRef.current = null;
      void refresh(true);
    }, 300);
  }, [refresh]);

  useEffect(() => { void refresh(); }, [refresh]);

  useEffect(() => {
    const channel = supabase
      .channel("container-unloading-live-board")
      .on("postgres_changes", { event: "*", schema: "public", table: "paquetes_registro" }, scheduleRefresh)
      .on("postgres_changes", { event: "*", schema: "public", table: "contenedor_paquetes" }, scheduleRefresh)
      .on("postgres_changes", { event: "*", schema: "public", table: "contenedores" }, scheduleRefresh)
      .subscribe((status) => setLive(status === "SUBSCRIBED"));
    const interval = window.setInterval(scheduleRefresh, 8000);
    return () => {
      window.clearInterval(interval);
      if (refreshTimerRef.current !== null) window.clearTimeout(refreshTimerRef.current);
      refreshTimerRef.current = null;
      supabase.removeChannel(channel);
    };
  }, [scheduleRefresh]);

  const selected = containers.find((container) => container.id === selectedId) || null;
  const term = filter.trim().toLowerCase();
  const rows = useMemo(() => {
    const shipments = selected?.shipments || [];
    return shipments.filter((shipment) => !term || [shipment.tracking, shipment.customer?.nombre, shipment.customer?.numero_cliente, shipment.customer?.puerto, shipment.estado, shipment.nombre_paqueteria].some((value) => String(value ?? "").toLowerCase().includes(term)));
  }, [selected, term]);
  const pending = rows.filter((shipment) => !isUnloaded(shipment));
  const unloaded = rows.filter(isUnloaded);
  const total = selected?.shipments.length || 0;
  const unloadedTotal = selected?.shipments.filter(isUnloaded).length || 0;
  const pendingTotal = Math.max(total - unloadedTotal, 0);
  const progress = total ? Math.round((unloadedTotal / total) * 100) : 0;

  useEffect(() => {
    const previous = previousPendingRef.current;
    previousPendingRef.current = selected ? pendingTotal : null;
    if (!selected || previous === null || previous > 15 || pendingTotal > 15 || pendingTotal === 0) return;
    try {
      const AudioContextConstructor = window.AudioContext;
      if (!AudioContextConstructor) return;
      const context = alertAudioRef.current || new AudioContextConstructor();
      alertAudioRef.current = context;
      if (context.state === "suspended") void context.resume();
      const now = context.currentTime + 0.03;
      [880, 1174].forEach((frequency, index) => {
        const oscillator = context.createOscillator();
        const gain = context.createGain();
        oscillator.frequency.value = frequency;
        oscillator.type = "sine";
        gain.gain.setValueAtTime(0.0001, now + index * 0.16);
        gain.gain.exponentialRampToValueAtTime(0.22, now + index * 0.16 + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + index * 0.16 + 0.18);
        oscillator.connect(gain).connect(context.destination);
        oscillator.start(now + index * 0.16);
        oscillator.stop(now + index * 0.16 + 0.2);
      });
    } catch { /* audio is optional; the visible alert remains available */ }
  }, [pendingTotal, selected]);

  const toggleFullscreen = async () => {
    try { if (!document.fullscreenElement) await document.documentElement.requestFullscreen(); else await document.exitFullscreen(); } catch { /* browser policy may block fullscreen */ }
  };

  if (loading) return <main className="unloading-live-screen"><div className="unloading-live-state">Loading container unloading board…</div></main>;

  return <main className="unloading-live-screen">
    <header className="unloading-live-header">
      <div>
        <p className="unloading-live-kicker">CARIBEX OPERATIONS</p>
        <h1>Container unloading</h1>
        <p className="unloading-live-subtitle">Live shipment progress and pending unload queue</p>
      </div>
      <div className="unloading-live-actions">
        <span className={`unloading-live-connection ${live ? "is-live" : ""}`}><span className="unloading-live-dot" />{live ? "Live" : "Polling"}</span>
        <span className="unloading-live-updated">{lastUpdated ? `Updated ${safeDate(lastUpdated)}` : "Connecting…"}</span>
        <button type="button" onClick={() => void refresh(true)} disabled={refreshing} title="Refresh board"><RefreshCw size={18} className={refreshing ? "unloading-spin" : ""} /></button>
        <button type="button" onClick={() => void toggleFullscreen()} title="Fullscreen"><Maximize2 size={18} /></button>
      </div>
    </header>

    {error && <div className="unloading-live-error" role="alert">{error}</div>}

    <section className="unloading-live-toolbar">
      <label>Container<select value={selectedId} onChange={(event) => setSelectedId(event.target.value)}><option value="">Select container</option>{containers.map((container) => <option key={container.id} value={container.id}>{container.codigo} · {container.shipments.length} shipments</option>)}</select></label>
      <label className="unloading-live-search">Search<input value={filter} onChange={(event) => setFilter(event.target.value)} placeholder="Tracking, customer, port…" /></label>
    </section>

    {!selected ? <div className="unloading-live-empty"><CircleDot size={44} /><strong>No container selected</strong><span>Select a container to monitor its unloading progress.</span></div> : <>
      <section className="unloading-live-container-heading">
        <div><p>MONITORING CONTAINER</p><h2>{selected.codigo}</h2><span>{selected.descripcion || "Container unloading session"} · Created {safeDate(selected.creado_en)}</span></div>
        <div className="unloading-live-progress-wrap"><div className="unloading-live-progress-label"><strong>{progress}%</strong><span>{unloadedTotal} of {total} unloaded</span></div><div className="unloading-live-progress"><span style={{ width: `${progress}%` }} /></div></div>
      </section>
      <section className="unloading-live-metrics" aria-label="Unloading totals">
        <article className="is-total"><span>Total in container</span><strong>{total}</strong><small>All linked shipments</small></article>
        <article className="is-complete"><span>Unloaded</span><strong>{unloadedTotal}</strong><small>Completed scans</small></article>
        <article className="is-pending"><span>Pending</span><strong>{total - unloadedTotal}</strong><small>Still on board</small></article>
      </section>
      {pendingTotal > 0 && pendingTotal <= 15 && <div className="unloading-live-threshold-alert" role="alert"><strong>Admin alert: {pendingTotal} shipment{pendingTotal === 1 ? "" : "s"} remaining</strong><span>This container is at the final unloading threshold. The alert will remain visible until the container is complete.</span></div>}
      <section className="unloading-live-columns">
        <div className="unloading-live-panel is-pending"><header><div><h3><WifiOff size={18} /> Pending unload</h3><p>Shipments still waiting to be scanned off the container</p></div><strong>{pending.length}</strong></header><ShipmentTable rows={pending} empty="No pending shipments. Container is fully unloaded." /></div>
        <div className="unloading-live-panel is-complete"><header><div><h3><CheckCircle2 size={18} /> Unloaded</h3><p>Shipments completed during this unloading session</p></div><strong>{unloaded.length}</strong></header><ShipmentTable rows={unloaded} empty="No shipments have been marked unloaded yet." completed /></div>
      </section>
    </>}
  </main>;
}

function ShipmentTable({ rows, empty, completed = false }: { rows: Shipment[]; empty: string; completed?: boolean }) {
  if (!rows.length) return <div className="unloading-live-table-empty">{empty}</div>;
  return <div className="unloading-live-table-wrap"><table className="unloading-live-table"><thead><tr><th>Customer</th><th>Account</th><th>Tracking</th><th>Port</th><th>Type</th><th>Time</th></tr></thead><tbody>{rows.map((shipment) => <tr className={completed ? "is-unloaded-row" : undefined} key={shipment.id}><td><strong>{shipment.customer?.nombre || "Unknown customer"}</strong></td><td>{shipment.customer?.numero_cliente || "—"}</td><td className="unloading-live-tracking">{shipment.tracking || "—"}</td><td>{formatPortName(shipment.customer?.puerto, "Unassigned")}</td><td>{shipment.tipo_paquete || shipment.nombre_paqueteria || shipment.contenido || "Shipment"}</td><td>{safeDate(shipment.fecha_descargado || shipment.hora_fecha)}</td></tr>)}</tbody></table></div>;
}
