"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Monitor, RefreshCw, Volume2, VolumeX } from "lucide-react";
import { supabase } from "../../lib/supabaseClient";
import { formatPortName } from "../../lib/port-format";
import { formatStaffDateTime } from "../../lib/staff-date-format";
import { newlyAddedTvCustomerIds, sortCustomerScreenPackagesNewestFirst } from "../../lib/customer-screen-data";
import { CUSTOMER_SCREEN_VERSION } from "../../lib/customer-screen-version";

type DisplayPackage = {
  id: string;
  tracking: string;
  dimensions: string | null;
  stage: string;
  created_at: string | null;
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
  counts: { total: number; unloaded: number; pickedUp: number; earlierPackages: number };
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
  const [highlightedQueueIds, setHighlightedQueueIds] = useState<Set<number>>(new Set());
  const audioContextRef = useRef<AudioContext | null>(null);
  const tvCustomerIdsRef = useRef<Set<string> | null>(null);
  const pendingAnnouncementCustomerIdsRef = useRef<string[]>([]);
  const pendingCardFlashCustomerIdsRef = useRef<Set<string>>(new Set());
  const arrivalFlashTimersRef = useRef<Map<number, number>>(new Map());
  const drainingAlertsRef = useRef(false);
  // Try autoplay where permitted; if blocked, keep arrivals queued until the operator enables sound.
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

      const beepCount = 3;
      const frequencyHz = 987.77;
      const beepLengthMs = 400;
      const gapMs = 250;
      const leadInMs = 30;
      const startAt = context.currentTime + leadInMs / 1000;
      for (let index = 0; index < beepCount; index += 1) {
        const at = startAt + index * (beepLengthMs + gapMs) / 1000;
        const endAt = at + beepLengthMs / 1000;
        const oscillator = context.createOscillator();
        const gain = context.createGain();
        oscillator.type = "square";
        oscillator.frequency.setValueAtTime(frequencyHz, at);
        // Short edge fades prevent clicks without shortening the 400 ms beep.
        gain.gain.setValueAtTime(0, at);
        gain.gain.linearRampToValueAtTime(0.28, at + 0.005);
        gain.gain.setValueAtTime(0.28, endAt - 0.005);
        gain.gain.linearRampToValueAtTime(0, endAt);
        oscillator.connect(gain);
        gain.connect(context.destination);
        oscillator.onended = () => { oscillator.disconnect(); gain.disconnect(); };
        oscillator.start(at);
        oscillator.stop(endAt);
      }
      // Wait for all three beeps and both gaps before the next queued alert.
      const sequenceLengthMs = leadInMs + beepCount * beepLengthMs + (beepCount - 1) * gapMs;
      await new Promise((resolve) => window.setTimeout(resolve, sequenceLengthMs));
      return true;
    } catch {
      return false;
    }
  }, []);

  const flashNewCustomerCard = useCallback((queueId: number) => {
    const existingTimer = arrivalFlashTimersRef.current.get(queueId);
    if (existingTimer !== undefined) window.clearTimeout(existingTimer);
    setHighlightedQueueIds((current) => new Set(current).add(queueId));
    const timer = window.setTimeout(() => {
      setHighlightedQueueIds((current) => {
        const next = new Set(current);
        next.delete(queueId);
        return next;
      });
      arrivalFlashTimersRef.current.delete(queueId);
    }, 3000);
    arrivalFlashTimersRef.current.set(queueId, timer);
  }, []);

  const drainAnnouncementQueue = useCallback(async () => {
    if (drainingAlertsRef.current) return;
    drainingAlertsRef.current = true;
    try {
      while (pendingAnnouncementCustomerIdsRef.current.length && soundEnabledRef.current) {
        const played = await playThreeBeeps();
        if (!played) {
          soundEnabledRef.current = false;
          setSoundEnabled(false);
          break;
        }
        pendingAnnouncementCustomerIdsRef.current.shift();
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
      const currentTvCustomerIds = new Set([
        ...active.map((entry) => entry.customer_id),
        ...(Array.isArray(nextDisplay.waiting_customer_ids) ? nextDisplay.waiting_customer_ids : []),
      ]);
      const previousTvCustomerIds = tvCustomerIdsRef.current;
      tvCustomerIdsRef.current = currentTvCustomerIds;
      const newlyAddedCustomerIds = newlyAddedTvCustomerIds(previousTvCustomerIds, Array.from(currentTvCustomerIds));
      for (const customerId of newlyAddedCustomerIds) {
        pendingAnnouncementCustomerIdsRef.current.push(customerId);
        pendingCardFlashCustomerIdsRef.current.add(customerId);
      }
      for (const entry of active) {
        if (pendingCardFlashCustomerIdsRef.current.delete(entry.customer_id)) flashNewCustomerCard(entry.queue_id);
      }
      setDisplay(nextDisplay);
      setLastUpdated(new Date().toISOString());
      setError(null);
      if (pendingAnnouncementCustomerIdsRef.current.length) void drainAnnouncementQueue();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Customer display is temporarily unavailable.");
    } finally {
      requestInFlightRef.current = false;
      setLoading(false);
    }
  }, [drainAnnouncementQueue, flashNewCustomerCard, router]);

  useEffect(() => {
    void refresh();
    const interval = window.setInterval(() => void refresh(), 10000);
    return () => window.clearInterval(interval);
  }, [refresh]);

  useEffect(() => () => {
    arrivalFlashTimersRef.current.forEach((timer) => window.clearTimeout(timer));
    arrivalFlashTimersRef.current.clear();
  }, []);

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
      if (enabled && pendingAnnouncementCustomerIdsRef.current.length) void drainAnnouncementQueue();
    } catch {
      soundEnabledRef.current = false;
      setSoundEnabled(false);
    }
  };

  const activeCustomers = useMemo(() => orderedActiveCustomers(display), [display]);
  const waitingCount = Math.max(display.waiting_count || 0, display.waiting_customer_ids.length);

  return <main className="customer-tv-screen">
    <header className="customer-tv-header">
      <div className="customer-tv-header-actions">
        <span className="customer-tv-version" aria-label={`Customer TV screen version ${CUSTOMER_SCREEN_VERSION}`} title={`Customer TV screen version ${CUSTOMER_SCREEN_VERSION}`}>TV v{CUSTOMER_SCREEN_VERSION}</span>
        <span className="customer-tv-sync">{lastUpdated ? `Updated / Actualizado ${displayDate(lastUpdated)}` : "Connecting / Conectando…"}</span>
        <button type="button" className={`customer-tv-sound-toggle${soundEnabled ? " is-active" : ""}`} style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", gap: "0.35rem", width: "auto", minWidth: 34, padding: "0 0.6rem", whiteSpace: "nowrap" }} onClick={() => void toggleSound()} aria-label={soundEnabled ? "Disable audio alerts / Desactivar alertas de audio" : "Enable audio alerts / Activar alertas de audio"} aria-pressed={soundEnabled} title={soundEnabled ? "Disable audio alerts / Desactivar alertas de audio" : "Enable audio alerts / Activar alertas de audio"}>{soundEnabled ? <Volume2 size={17} /> : <VolumeX size={17} />}<span>{soundEnabled ? "Sound on / Sonido activado" : "Enable sound / Activar sonido"}</span></button>
        <button type="button" onClick={() => void refresh()} aria-label="Refresh TV display / Actualizar pantalla" title="Refresh / Actualizar"><RefreshCw size={17} /></button>
      </div>
    </header>

    {error && <div className="customer-tv-error" role="alert">{error}</div>}
    {loading && !lastUpdated && <div className="customer-tv-empty" role="status"><Monitor size={40} /><strong>Loading customer display… / Cargando pantalla…</strong></div>}
    {!loading && !error && activeCustomers.length === 0 && <div className="customer-tv-empty"><Monitor size={44} /><strong>No customers on TV / No hay clientes en pantalla</strong><span>{waitingCount ? `${waitingCount} customer(s) waiting in the queue / cliente(s) esperando en la fila.` : "Add a customer from CRM to show their package details here. / Agregue un cliente desde CRM para mostrar sus paquetes aquí."}</span></div>}

    {activeCustomers.length > 0 && <>
      {waitingCount > 0 && <section className="customer-tv-queue-summary" aria-live="polite"><strong>{waitingCount} waiting / esperando</strong></section>}
      <section className="customer-tv-customer-grid" aria-label="Active customers / Clientes activos">
        {activeCustomers.map((entry) => {
          const packages = sortCustomerScreenPackagesNewestFirst(entry.packages || []);
          return <article className={`customer-tv-customer-card${highlightedQueueIds.has(entry.queue_id) ? " is-arrival-highlighted" : ""}`} key={entry.queue_id}>
            <div className="customer-tv-card-summary">
              <div className="customer-tv-card-account" aria-label={`Account / Cuenta ${entry.customer.account_number ?? "not recorded"}`}>
                <strong>{entry.customer.account_number ?? "—"}</strong>
              </div>
              <div className="customer-tv-card-counts" aria-label="Package counts / Conteo de paquetes">
                <div className="is-unloaded"><strong>{entry.counts?.unloaded ?? 0}</strong><small><span>Descargadas</span><span>Unloaded</span></small></div>
                <div className="is-picked-up"><strong>{entry.counts?.pickedUp ?? 0}</strong><small><span>Retiradas</span><span>Picked up</span></small></div>
                <div className="is-earlier" title="Older unloaded packages still in storage from previous containers / Paquetes descargados anteriores que siguen almacenados"><strong>{entry.counts?.earlierPackages ?? 0}</strong><small><span>Anteriores</span><span>Earlier</span></small></div>
              </div>
            </div>
            <div className="customer-tv-card-customer">
              <h1>{entry.customer.name}</h1>
              {entry.customer.port && <p>{formatPortName(entry.customer.port, "Location not recorded / Ubicación no registrada")}</p>}
            </div>
            {packages.length ? <div className="customer-tv-card-package-list">{packages.map((item) => {
              return <div className="customer-tv-card-package" key={item.id}>
                <div className="customer-tv-card-package-main">
                  <strong className="is-not-picked-up">{item.tracking}</strong>
                  {item.dimensions && <span className="customer-tv-card-package-dimensions">{item.dimensions.replace(/\s*×\s*/g, "x")}</span>}
                </div>
              </div>;
            })}</div> : <p className="customer-tv-panel-empty">No unloaded shipments are ready for pickup / No hay envíos descargados listos para retiro.</p>}
          </article>;
        })}
      </section>
    </>}
  </main>;
}
