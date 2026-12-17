"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Image from "next/image";
import { useRouter } from "next/navigation";
import { ArrowRight, CheckCircle2, Keyboard, LogOut, PackageCheck, Play, ScanLine, Search, Square, Undo2, UserRound, XCircle } from "lucide-react";
import { Html5Qrcode, Html5QrcodeSupportedFormats } from "html5-qrcode";
import { supabase } from "../../lib/supabaseClient";
import { detectCarrier } from "../lib/carrierDetection";
import { formatPortName } from "../../lib/port-format";
import { SHIPMENT_STAGE_COLORS, WORKFLOW_STAGE_COLORS, tabColorStyle } from "../../lib/shipment-colors";
import { listScannerOperations, queueScannerOperation, removeScannerOperation, type QueuedScannerOperation } from "../../lib/scanner-offline-queue";
import styles from "./scanner-workflow.module.css";

type WorkflowStep = { key: string; status: string; label: string; description: string };
type Shipment = { id: string; tracking: string; nombre_paqueteria: string | null; tipo_paquete: string | null; estado: string | null; numero_cliente?: { numero_cliente?: number; nombre?: string; puerto?: string | null } | { numero_cliente?: number; nombre?: string; puerto?: string | null }[] | null };
type WorkflowResponse = { shipment: Shipment; current: WorkflowStep; next: WorkflowStep | null; workflow: WorkflowStep[] };

function scannerErrorMessage(status: number, payload: any, scannedCode: string) {
  const serverMessage = typeof payload?.error === "string" ? payload.error : "The scanner action failed.";
  if (status === 404 || payload?.code === "NOT_FOUND") {
    return `No shipment was found for “${scannedCode}”. Scan the shipping barcode again, or verify that this tracking number was registered in Receiving.`;
  }
  if (status === 401) return "Your staff session has expired. Sign in again before scanning.";
  if (status === 409 && payload?.code === "CONCURRENT_WORKFLOW_UPDATE") {
    return "Another scanner updated this shipment first. Scan it again to refresh its current status.";
  }
  if (status === 400 && !payload?.error) return "The scanner sent an empty or invalid barcode. Scan the label again.";
  return serverMessage;
}

function parseCode(raw: string) {
  const text = raw.trim();
  if (!text) return "";
  try {
    const parsed = JSON.parse(text);
    if (parsed?.tracking) {
      const tracking = String(parsed.tracking).trim();
      return detectCarrier(tracking).trackingNumber || tracking;
    }
    if (parsed?.id) return String(parsed.id).trim();
  } catch { /* plain tracking */ }
  const urlMatch = text.match(/pedidos\/([0-9a-f-]{36})/i);
  if (urlMatch?.[1]) return urlMatch[1];

  const plainCode = text.replace(/^CARIBEX:/i, "").trim();
  const detected = detectCarrier(plainCode);
  return detected.trackingNumber || plainCode;
}

export default function ScannerWorkflowPage() {
  const router = useRouter();
  const [sessionReady, setSessionReady] = useState(false);
  const [operator, setOperator] = useState("Staff");
  const [canReversePickup, setCanReversePickup] = useState(false);
  const [manualCode, setManualCode] = useState("");
  const [shipment, setShipment] = useState<WorkflowResponse | null>(null);
  const [message, setMessage] = useState<{ tone: "success" | "error" | "info"; text: string } | null>(null);
  const [loading, setLoading] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [scanning, setScanning] = useState(false);
  const scannerRef = useRef<Html5Qrcode | null>(null);
  const [scannerSessionToken, setScannerSessionToken] = useState<string | null>(null);
  const [pendingOperations, setPendingOperations] = useState<QueuedScannerOperation[]>([]);
  const [replayingQueue, setReplayingQueue] = useState(false);
  const replayInFlightRef = useRef(false);
  const manualInputRef = useRef<HTMLInputElement | null>(null);

  const refreshQueue = useCallback(async () => {
    try { setPendingOperations(await listScannerOperations()); } catch { setPendingOperations([]); }
  }, []);

  const stopCamera = useCallback(async () => {
    const scanner = scannerRef.current;
    if (!scanner) return;
    scannerRef.current = null;
    try { await scanner.stop(); } catch { /* already stopped */ }
    try { scanner.clear(); } catch { /* already cleared */ }
    setScanning(false);
  }, []);

  useEffect(() => {
    let active = true;
    const loadUser = async () => {
      const { data } = await supabase.auth.getUser();
      if (!active) return;
      if (!data.user) { router.replace("/login"); return; }
      const [{ data: admin }, { data: staff }] = await Promise.all([
        supabase.from("administradores").select("id").eq("id", data.user.id).maybeSingle(),
        supabase.from("personal").select("nombre, nombre_personal, permissions").eq("id", data.user.id).maybeSingle(),
      ]);
      if (!admin && !staff) { await supabase.auth.signOut(); router.replace("/login"); return; }
      setCanReversePickup(Boolean(admin) || staff?.permissions?.admin_reverse_pickup === true);
      setOperator(staff?.nombre || staff?.nombre_personal || data.user.email || "Staff");
      const { data: currentSession } = await supabase.auth.getSession();
      const refreshToken = currentSession.session?.refresh_token;
      if (refreshToken) {
        const sessionResponse = await fetch("/api/scanner-auth", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            refresh_token: refreshToken,
            device_label: "Caribex scanner",
            device_platform: typeof navigator !== "undefined" ? navigator.platform || "web" : "web",
            app_version: "web",
          }),
        });
        const sessionPayload = await sessionResponse.json();
        if (sessionResponse.ok && sessionPayload.session?.scanner_session_token) {
          await supabase.auth.setSession({ access_token: sessionPayload.session.access_token, refresh_token: sessionPayload.session.refresh_token });
          setScannerSessionToken(sessionPayload.session.scanner_session_token);
          sessionStorage.setItem("caribex_scanner_session", sessionPayload.session.scanner_session_token);
        }
      }
      setSessionReady(true);
    };
    void loadUser();
    return () => { active = false; void stopCamera(); };
  }, [router, stopCamera]);

  useEffect(() => {
    if (!sessionReady || scanning) return;
    const focusInput = () => manualInputRef.current?.focus();
    focusInput();
    const timer = window.setTimeout(focusInput, 250);
    return () => window.clearTimeout(timer);
  }, [sessionReady, scanning, shipment]);

  useEffect(() => {
    if (!sessionReady) return;
    void refreshQueue();
    const handleOnline = () => { void replayQueuedOperations(); };
    window.addEventListener("online", handleOnline);
    return () => window.removeEventListener("online", handleOnline);
  }, [sessionReady, refreshQueue]);

  const lookup = useCallback(async (code: string) => {
    const parsedCode = parseCode(code);
    if (!parsedCode) return;
    setLoading(true); setMessage(null); setShipment(null); setManualCode(parsedCode);
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      const token = sessionData.session?.access_token;
      if (!token) throw new Error("Your session has expired. Please sign in again.");
      const activeScannerSession = scannerSessionToken || sessionStorage.getItem("caribex_scanner_session") || "";
      const response = await fetch(`/api/scanner-workflow?code=${encodeURIComponent(parsedCode)}`, { headers: { Authorization: `Bearer ${token}`, "x-scanner-session": activeScannerSession } });
      const payload = await response.json();
      if (!response.ok) throw new Error(scannerErrorMessage(response.status, payload, parsedCode));
      setShipment(payload as WorkflowResponse);
      setMessage({ tone: "info", text: payload.next ? `Ready for: ${payload.next.label}` : "This shipment is already complete." });
    } catch (error) {
      setMessage({ tone: "error", text: error instanceof Error ? error.message : "The scanner could not look up this shipment." });
    } finally { setLoading(false); }
  }, [scannerSessionToken]);

  const startCamera = async () => {
    setMessage(null);
    setScanning(true);
    try {
      if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
        throw new Error("Camera requires the secure HTTPS site. Open the Caribex page using https:// and allow camera access in the browser.");
      }
      const formatsToSupport = [
        Html5QrcodeSupportedFormats.QR_CODE,
        Html5QrcodeSupportedFormats.CODE_128,
        Html5QrcodeSupportedFormats.CODE_39,
        Html5QrcodeSupportedFormats.CODE_93,
        Html5QrcodeSupportedFormats.CODABAR,
        Html5QrcodeSupportedFormats.ITF,
        Html5QrcodeSupportedFormats.EAN_13,
        Html5QrcodeSupportedFormats.EAN_8,
        Html5QrcodeSupportedFormats.UPC_A,
        Html5QrcodeSupportedFormats.UPC_E,
        Html5QrcodeSupportedFormats.PDF_417,
        Html5QrcodeSupportedFormats.DATA_MATRIX,
      ];
      const scanner = new Html5Qrcode("workflow-qr-reader");
      scannerRef.current = scanner;
      await scanner.start({ facingMode: "environment" }, {
        fps: 15,
        qrbox: (viewfinderWidth: number, viewfinderHeight: number) => ({
          width: Math.min(Math.max(Math.floor(viewfinderWidth * 0.92), 280), 720),
          height: Math.min(Math.max(Math.floor(viewfinderHeight * 0.32), 160), 260),
        }),
        formatsToSupport,
      } as any, async (decoded) => {
        await stopCamera();
        await lookup(decoded);
      }, () => undefined);
    } catch (error) {
      setScanning(false);
      scannerRef.current = null;
      const reason = error instanceof Error ? error.message : "The browser could not open the camera.";
      setMessage({ tone: "error", text: `${reason} You can use the handheld scanner or enter the tracking number.` });
    }
  };

  const activateHandheldScanner = () => {
    setMessage({ tone: "info", text: "Handheld scanner ready — scan the barcode now. A scanner that types into the field and sends Enter will submit automatically." });
    manualInputRef.current?.focus();
  };

  const advance = async () => {
    if (!shipment?.next) return;
    setUpdating(true); setMessage(null);
    const operation: QueuedScannerOperation = {
      operation_id: crypto.randomUUID(),
      shipment_id: shipment.shipment.id,
      next_key: shipment.next.key,
      queued_at: new Date().toISOString(),
    };
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      const token = sessionData.session?.access_token;
      const activeScannerSession = scannerSessionToken || sessionStorage.getItem("caribex_scanner_session") || "";
      const response = await fetch("/api/scanner-workflow", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token || ""}`, "x-scanner-session": activeScannerSession }, body: JSON.stringify({ ...operation, operation_id: operation.operation_id }) });
      const payload = await response.json();
      if (!response.ok) {
        if (response.status >= 500) {
          await queueScannerOperation(operation);
          await refreshQueue();
          setMessage({ tone: "info", text: "Pending, not complete. The scanner will retry this operation when the connection returns." });
          return;
        }
        if (response.status === 409 && payload?.code === "CONCURRENT_WORKFLOW_UPDATE") {
          setShipment(null);
          setMessage({ tone: "error", text: "Another scanner updated this shipment first. Scan it again to refresh its current status." });
          return;
        }
        throw new Error(payload.error || "Status update failed");
      }
      setShipment((current) => current ? { ...current, current: payload.current, next: null, shipment: { ...current.shipment, estado: payload.current.status } } : current);
      setMessage({ tone: "success", text: `${payload.tracking} moved to ${payload.current.label}.` });
    } catch (error) {
      if (error instanceof TypeError || !navigator.onLine) {
        await queueScannerOperation(operation);
        await refreshQueue();
        setMessage({ tone: "info", text: "Pending, not complete. The scanner will retry this operation when the connection returns." });
      } else {
        setMessage({ tone: "error", text: error instanceof Error ? error.message : "Status update failed" });
      }
    } finally { setUpdating(false); }
  };

  const reversePickup = async () => {
    if (!canReversePickup || shipment?.current.key !== "PICKED_UP") return;
    const reason = window.prompt("Reason for reversing this pickup:")?.trim() || "";
    if (!reason) return;
    setUpdating(true); setMessage(null);
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      const token = sessionData.session?.access_token;
      const activeScannerSession = scannerSessionToken || sessionStorage.getItem("caribex_scanner_session") || "";
      const response = await fetch("/api/scanner-workflow", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token || ""}`, "x-scanner-session": activeScannerSession }, body: JSON.stringify({ action: "reverse_pickup", shipment_id: shipment.shipment.id, reason }) });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error || "Pickup reversal failed");
      const unloaded = shipment.workflow.find((step) => step.key === "UNLOADED");
      if (unloaded) setShipment((current) => current ? { ...current, current: unloaded, next: current.workflow.find((step) => step.key === "PICKED_UP") || null, shipment: { ...current.shipment, estado: unloaded.status } } : current);
      setMessage({ tone: "success", text: `${payload.tracking || shipment.shipment.tracking} was restored to Ready for Pickup.` });
    } catch (error) { setMessage({ tone: "error", text: error instanceof Error ? error.message : "Pickup reversal failed" }); }
    finally { setUpdating(false); }
  };

  async function replayQueuedOperations() {
    if (replayInFlightRef.current || !navigator.onLine) return;
    replayInFlightRef.current = true;
    setReplayingQueue(true);
    try {
      const queued = await listScannerOperations();
      for (const operation of queued) {
        const { data: sessionData } = await supabase.auth.getSession();
        const token = sessionData.session?.access_token;
        const activeScannerSession = scannerSessionToken || sessionStorage.getItem("caribex_scanner_session") || "";
        if (!token || !activeScannerSession) break;
        let response: Response;
        try {
          response = await fetch("/api/scanner-workflow", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}`, "x-scanner-session": activeScannerSession }, body: JSON.stringify(operation) });
        } catch { break; }
        const payload = await response.json().catch(() => ({}));
        if (response.ok) {
          await removeScannerOperation(operation.operation_id);
          setMessage({ tone: "success", text: `${payload.tracking || operation.shipment_id} queued operation completed.` });
          continue;
        }
        if (response.status >= 500) break;
        await removeScannerOperation(operation.operation_id);
        setMessage({ tone: "error", text: payload.error || "A queued scanner operation could not be completed." });
        break;
      }
    } finally {
      replayInFlightRef.current = false;
      setReplayingQueue(false);
      await refreshQueue();
    }
  }

  const scanNext = () => {
    setShipment(null);
    setManualCode("");
    setMessage(null);
    window.setTimeout(() => manualInputRef.current?.focus(), 0);
  };
  const logout = async () => { await supabase.auth.signOut(); router.replace("/login"); };

  if (!sessionReady) return <main className={styles.loading}>Loading workflow app…</main>;

  return <main className={styles.app}>
    <header className={styles.header}>
      <div className={styles.brand}><Image src="/imagenes/logo-pages.png" alt="Caribex Logistics Group" width={176} height={75} priority /><div><strong>Workflow App</strong><span>Status updates only</span></div></div>
      <div className={styles.headerActions}><span className={styles.operator}><UserRound size={16} /> {operator}</span><button className={styles.iconButton} onClick={() => void logout()} title="Log out" aria-label="Log out"><LogOut size={18} /></button></div>
    </header>
    <section className={styles.shell}>
      <div className={styles.hero}><div><p className={styles.eyebrow}>CARIBEX OPERATIONS</p><h1>Move a shipment through its workflow</h1><p>Scan a label, review the current status, and apply only the next allowed status.</p></div><div className={styles.heroIcon}><PackageCheck size={34} /></div></div>
      <div className={styles.workflow}>
        {(shipment?.workflow || [
          { key: "RECEIVED", label: "Received" },
          { key: "CHECK_IN", label: "Check In" },
          { key: "IN_TRANSIT", label: "In Transit" },
          { key: "UNLOADED", label: "Ready for Pickup" },
          { key: "PICKED_UP", label: "Picked Up" },
        ]).map((step: any, index: number) => {
          const activeIndex = shipment ? shipment.workflow.findIndex((item) => item.key === shipment.current.key) : -1;
          const palette = WORKFLOW_STAGE_COLORS[step.key] || SHIPMENT_STAGE_COLORS.RECEIVED;
          return <div
            className={`${styles.workflowStep} ${shipment && index === activeIndex ? styles.active : ""} ${shipment && index < activeIndex ? styles.completed : ""}`}
            key={step.key}
            style={{ ...tabColorStyle(palette), color: palette.color }}
          >
            <span>{index + 1}</span>
            <small>{step.label}</small>
            {index < 4 && <ArrowRight size={15} />}
          </div>;
        })}
      </div>
      <div className={styles.scanCard}>
        <div className={styles.cardTitle}><div><h2>Scan shipment</h2><p>Use your phone camera, a dedicated handheld scanner, or type the tracking number.</p></div><ScanLine size={25} /></div>
        {scanning && <div className={styles.cameraWrap}><div id="workflow-qr-reader" /><button type="button" className={styles.secondaryButton} onClick={() => void stopCamera()}><Square size={16} /> Stop camera</button></div>}
        {!scanning && <div className={styles.scanActions}><button type="button" className={styles.primaryButton} onClick={() => void startCamera()}><Play size={18} /> Scan with camera</button><div className={styles.or}><span>or</span></div><button type="button" className={styles.secondaryButton} onClick={activateHandheldScanner}><Keyboard size={18} /> Activate handheld scanner</button><form className={styles.manualForm} onSubmit={(event) => { event.preventDefault(); void lookup(manualCode); }}><Keyboard size={18} /><input ref={manualInputRef} autoFocus autoComplete="off" value={manualCode} onChange={(event) => setManualCode(event.target.value)} placeholder="Scan or enter tracking number" aria-label="Tracking number" /><button type="submit" disabled={loading || !manualCode.trim()}><Search size={17} /> Find</button></form></div>}
        {loading && <div className={styles.busy}>Looking up shipment…</div>}
        {message && <div className={`${styles.message} ${styles[message.tone]}`} role={message.tone === "error" ? "alert" : "status"} aria-live="assertive">{message.tone === "success" ? <CheckCircle2 size={20} /> : message.tone === "error" ? <XCircle size={20} /> : <ScanLine size={20} />}<div><strong>{message.tone === "error" ? "SCAN ERROR" : message.tone === "success" ? "SCAN COMPLETE" : "SCANNER READY"}</strong><span>{message.text}</span></div></div>}
        {pendingOperations.length > 0 && <div className={styles.queuePanel} role="status"><div><strong>{pendingOperations.length} pending operation{pendingOperations.length === 1 ? "" : "s"}</strong><span>Not complete until the server confirms. Retry occurs on reconnect.</span></div><button type="button" className={styles.queueRetryButton} onClick={() => void replayQueuedOperations()} disabled={replayingQueue || !navigator.onLine}>{replayingQueue ? "Retrying…" : "Retry now"}</button></div>}
      </div>
      {shipment && <section className={styles.shipmentCard}><div className={styles.shipmentTop}><div><p className={styles.eyebrow}>SHIPMENT FOUND</p><h2>{shipment.shipment.tracking}</h2><p>{shipment.shipment.nombre_paqueteria || "Carrier not recorded"} · {shipment.shipment.tipo_paquete || "Package"}</p></div><span className={styles.currentBadge}>{shipment.current.label}</span></div><div className={styles.details}><div><small>Customer</small><strong>{Array.isArray(shipment.shipment.numero_cliente) ? shipment.shipment.numero_cliente[0]?.nombre : shipment.shipment.numero_cliente?.nombre || "Unassigned"}</strong></div><div><small>Account</small><strong>{Array.isArray(shipment.shipment.numero_cliente) ? shipment.shipment.numero_cliente[0]?.numero_cliente || "—" : shipment.shipment.numero_cliente?.numero_cliente || "—"}</strong></div><div><small>Port / Location</small><strong>{formatPortName(Array.isArray(shipment.shipment.numero_cliente) ? shipment.shipment.numero_cliente[0]?.puerto : shipment.shipment.numero_cliente?.puerto)}</strong></div><div><small>Current database status</small><strong>{shipment.shipment.estado || "—"}</strong></div></div><div className={styles.nextAction}>{shipment.next ? <><div><small>NEXT ALLOWED ACTION</small><h3>{shipment.next.label}</h3><p>{shipment.next.description}</p></div><button type="button" className={styles.advanceButton} onClick={() => void advance()} disabled={updating}><CheckCircle2 size={19} /> {updating ? "Updating…" : `Move to ${shipment.next.label}`}</button></> : <div className={styles.complete}><CheckCircle2 size={23} /><div><h3>Workflow complete</h3><p>This shipment is already marked picked up.</p></div></div>}</div>{canReversePickup && shipment.current.key === "PICKED_UP" && <button type="button" className={styles.secondaryButton} onClick={() => void reversePickup()} disabled={updating}><Undo2 size={17} /> Revert Pickup</button>}<button type="button" className={styles.scanNextButton} onClick={scanNext}><ScanLine size={18} /> Scan next shipment</button></section>}
    </section>
  </main>;
}
