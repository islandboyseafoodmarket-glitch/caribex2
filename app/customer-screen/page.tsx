"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Monitor, RefreshCw, Volume2, VolumeX } from "lucide-react";
import { supabase } from "../../lib/supabaseClient";
import { formatPortName } from "../../lib/port-format";
import { formatStaffDateTime } from "../../lib/staff-date-format";
import { isCustomerScreenPackagePickedUp, sortCustomerScreenPackagesNewestFirst } from "../../lib/customer-screen-data";

type DisplayPackage = {
  id: string;
  tracking: string;
  kind: string;
  dimensions: string | null;
  status: string;
  stage: string;
  container_labels: string[];
  last_scan_at: string | null;
};

type DisplayCustomer = {
  id: string;
  name: string;
  account_number: number | null;
  port: string | null;
};

type DisplayCustomerEntry = {
  queue_id: number;
  customer_id: string;
  added_at: string;
  customer: DisplayCustomer;
  packages: DisplayPackage[];
  counts: { total: number; unloaded: number; pickedUp: number; earlierContainers: number };
};

type DisplayData = {
  customers: DisplayCustomerEntry[];
  active_customer_ids: string[];
  waiting_customer_ids: string[];
  waiting_count: number;
};

const EMPTY_DISPLAY: DisplayData = {
  customers: [],
  active_customer_ids: [],
  waiting_customer_ids: [],
  waiting_count: 0,
};
const MAX_ACTIVE_CUSTOMERS = 12;

function displayDate(value: string | null) {
  if (!value) return "Date not recorded / Fecha no registrada";
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? formatStaffDateTime(date) : "Date not recorded / Fecha no registrada";
}

function stageLabel(stage: string) {
  if (stage === "FLORIDA") return "Received in Florida / Recibido en Florida";
  if (stage === "WAITING_CONTAINER") return "Waiting for a container / En espera de contenedor";
  if (stage === "ON_CONTAINER") return "On container / En contenedor";
  if (stage === "ROATAN_PICKUP") return "Unloaded · waiting for pickup / Descargado · esperando retiro";
  if (stage === "PICKED_UP") return "Picked up / Retirado";
  return "Status not classified / Estado sin clasificar";
}

function orderedActiveCustomers(display: DisplayData) {
  const entries = new Map(display.customers.map((entry) => [entry.customer_id, entry]));
  const orderedIds = display.active_customer_ids.length
    ? display.active_customer_ids.slice(0, MAX_ACTIVE_CUSTOMERS)
    : display.customers.slice(0, MAX_ACTIVE_CUSTOMERS).map((entry) => entry.customer_id);
  return orderedIds.flatMap((id) => {
    const entry = entries.get(id);
    return entry ? [entry] : [];
  });
}

export default function CustomerScreenPage() {
  const router = useRouter();
  const [display, setDisplay] = useState<DisplayData>(EMPTY_DISPLAY);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [lastUpdated, setLastUpdated] = useState<string | null>(null);
  const [soundEnabled, setSoundEnabled] = useState(false);
  const audioContextRef = useRef<AudioContext | null>(null);
  const activeQueueIdsRef = useRef<Set<number> | null>(null);
  const processedQueueIdsRef = useRef<Set<number>>(new Set());
  const pendingQueueIdsRef = useRef<number[]>([]);
  const drainingAlertsRef = useRef(false);
  // Try audio on first arrival; browsers may reject this until staff taps the speaker control.
  const soundEnabledRef = useRef(true);
  const requestInFlightRef = useRef(false);

  const playThreeBeeps = useCallback(async () => {
    try {
      const AudioContextConstructor = window.AudioContext;
      if (!AudioContextConstructor) return false;
      let context = audioContextRef.current;
      if (!context || context.state === "closed") {
        context = new AudioContextConstructor();
        audioContextRef.current = context;
      }
      if (context.state === "suspended") await context.resume();
      if (context.state !== "running") return false;

      const startAt = context.currentTime + 0.03;
      [0, 0.24, 0.48].forEach((offset) => {
        const at = startAt + offset;
        const oscillator = context.createOscillator();
        const gain = context.createGain();
        oscillator.type = "sine";
        oscillator.frequency.setValueAtTime(880, at);
        gain.gain.setValueAtTime(0.0001, at);
        gain.gain.exponentialRampToValueAtTime(0.075, at + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.14);
        oscillator.connect(gain);
        gain.connect(context.destination);
        oscillator.start(at);
        oscillator.stop(at + 0.15);
      });
      // Wait through the final tone so queued customer alerts never overlap.
      await new Promise((resolve) => window.setTimeout(resolve, 700));
      return true;
    } catch {
      return false;
    }
  }, []);

  const drainAnnouncementQueue = useCallback(async () => {
    if (drainingAlertsRef.current) return;
    drainingAlertsRef.current = true;
    try {
      while (pendingQueueIdsRef.current.length && soundEnabledRef.current) {
        const played = await playThreeBeeps();
        if (!played) {
          soundEnabledRef.current = false;
          setSoundEnabled(false);
          break;
        }
        pendingQueueIdsRef.current.shift();
        setSoundEnabled(true);
      }
    } finally {
      drainingAlertsRef.current = false;
    }
  }, [playThreeBeeps]);

  const refresh = useCallback(async () => {
    if (requestInFlightRef.current) return;
    requestInFlightRef.current = true;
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
      const nextDisplay = body as DisplayData;
      const active = orderedActiveCustomers(nextDisplay);
      const nextActiveIds = new Set(active.map((entry) => entry.queue_id));
      const previousActiveIds = activeQueueIdsRef.current;
      activeQueueIdsRef.current = nextActiveIds;
      for (const entry of active) {
        if (!previousActiveIds?.has(entry.queue_id) && !processedQueueIdsRef.current.has(entry.queue_id)) {
          processedQueueIdsRef.current.add(entry.queue_id);
          pendingQueueIdsRef.current.push(entry.queue_id);
        }
      }
      setDisplay(nextDisplay);
      setLastUpdated(new Date().toISOString());
      setError(null);
      if (pendingQueueIdsRef.current.length) void drainAnnouncementQueue();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Customer display is temporarily unavailable.");
    } finally {
      requestInFlightRef.current = false;
      setLoading(false);
    }
  }, [drainAnnouncementQueue, router]);

  useEffect(() => {
    void refresh();
    const interval = window.setInterval(() => void refresh(), 10000);
    return () => window.clearInterval(interval);
  }, [refresh]);

  const toggleSound = async () => {
    if (soundEnabled) {
      soundEnabledRef.current = false;
      setSoundEnabled(false);
      return;
    }
    try {
      const AudioContextConstructor = window.AudioContext;
      if (!AudioContextConstructor) return;
      const context = audioContextRef.current || new AudioContextConstructor();
      audioContextRef.current = context;
      if (context.state === "suspended") await context.resume();
      const enabled = context.state === "running";
      soundEnabledRef.current = enabled;
      setSoundEnabled(enabled);
      if (enabled && pendingQueueIdsRef.current.length) void drainAnnouncementQueue();
    } catch {
      soundEnabledRef.current = false;
      setSoundEnabled(false);
    }
  };

  const activeCustomers = useMemo(() => orderedActiveCustomers(display), [display]);
  const waitingCount = Math.max(display.waiting_count || 0, display.waiting_customer_ids.length);

  return <main className="customer-tv-screen">
    <header className="customer-tv-header">
      <div className="customer-tv-brand"><strong>Customer package display</strong><span>Pantalla de paquetes para clientes</span></div>
      <div className="customer-tv-header-actions">
        <span className="customer-tv-live"><i aria-hidden="true" /> Live display / En vivo</span>
        <span className="customer-tv-sync">{lastUpdated ? `Updated / Actualizado ${displayDate(lastUpdated)}` : "Connecting / Conectando…"}</span>
        <button type="button" className={`customer-tv-sound-toggle${soundEnabled ? " is-active" : ""}`} onClick={() => void toggleSound()} aria-label={soundEnabled ? "Disable audio alerts / Desactivar alertas de audio" : "Enable audio alerts / Activar alertas de audio"} aria-pressed={soundEnabled} title={soundEnabled ? "Disable audio alerts / Desactivar alertas de audio" : "Enable audio alerts / Activar alertas de audio"}>{soundEnabled ? <Volume2 size={17} /> : <VolumeX size={17} />}</button>
        <button type="button" onClick={() => void refresh()} aria-label="Refresh TV display / Actualizar pantalla" title="Refresh / Actualizar"><RefreshCw size={17} /></button>
      </div>
    </header>

    {error && <div className="customer-tv-error" role="alert">{error}</div>}
    {loading && !lastUpdated && <div className="customer-tv-empty" role="status"><Monitor size={40} /><strong>Loading customer display… / Cargando pantalla…</strong></div>}
    {!loading && !error && activeCustomers.length === 0 && <div className="customer-tv-empty"><Monitor size={44} /><strong>No customers on TV / No hay clientes en pantalla</strong><span>{waitingCount ? `${waitingCount} customer(s) waiting in the queue / cliente(s) esperando en la fila.` : "Add a customer from CRM to show their package details here. / Agregue un cliente desde CRM para mostrar sus paquetes aquí."}</span></div>}

    {activeCustomers.length > 0 && <>
      <section className="customer-tv-queue-summary" aria-live="polite">
        <span>{activeCustomers.length} / {MAX_ACTIVE_CUSTOMERS} active customer(s) / cliente(s) activos</span>
        {waitingCount > 0 && <strong>{waitingCount} waiting / esperando</strong>}
      </section>
      <section className="customer-tv-customer-grid" aria-label="Active customers / Clientes activos">
        {activeCustomers.map((entry) => {
          const packages = sortCustomerScreenPackagesNewestFirst(entry.packages || []);
          return <article className="customer-tv-customer-card" key={entry.queue_id}>
            <div className="customer-tv-card-account">Account / Cuenta <strong>#{entry.customer.account_number ?? "—"}</strong></div>
            <div className="customer-tv-card-counts" aria-label="Package counts / Conteo de paquetes">
              <div><small>Descargadas / Unloaded</small><strong>{entry.counts?.unloaded ?? 0}</strong></div>
              <div><small>Retiradas / Picked up</small><strong>{entry.counts?.pickedUp ?? 0}</strong></div>
              <div><small>Anteriores / Earlier</small><strong>{entry.counts?.earlierContainers ?? 0}</strong></div>
            </div>
            <div className="customer-tv-card-customer">
              <h1>{entry.customer.name}</h1>
              {entry.customer.port && <p>{formatPortName(entry.customer.port, "Location not recorded / Ubicación no registrada")}</p>}
            </div>
            <div className="customer-tv-card-package-heading"><span>Tracking / Seguimiento</span><span>{packages.length} package(s) / paquete(s)</span></div>
            {packages.length ? <div className="customer-tv-card-package-list">{packages.map((item) => {
              const pickedUp = isCustomerScreenPackagePickedUp(item.stage);
              return <div className="customer-tv-card-package" key={item.id}>
                <div className="customer-tv-card-package-main">
                  <strong className={pickedUp ? "is-picked-up" : "is-not-picked-up"}>{item.tracking}</strong>
                  <span>{item.kind}{item.dimensions ? ` · ${item.dimensions}` : ""}</span>
                </div>
                <div className="customer-tv-card-package-detail">
                  <span className={`customer-tv-package-status${pickedUp ? " is-picked-up" : " is-neutral"}`}>{stageLabel(item.stage)}</span>
                  {item.container_labels?.length > 0 && <span className="customer-tv-package-container">Container / Contenedor: {item.container_labels.join(", ")}</span>}
                  <span className="customer-tv-package-date">Last scan / Último escaneo: {displayDate(item.last_scan_at)}</span>
                </div>
              </div>;
            })}</div> : <p className="customer-tv-panel-empty">No packages to display / No hay paquetes para mostrar.</p>}
          </article>;
        })}
      </section>
    </>}
  </main>;
}
