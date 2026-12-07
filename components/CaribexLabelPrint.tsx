"use client";

import { useEffect, useState } from "react";
import QRCode from "qrcode";

export type CaribexLabelData = {
  tracking: string;
  customerName?: string | null;
  accountNumber?: number | null;
  carrier?: string | null;
  packageType?: string | null;
  details?: string | null;
  boxCode?: string | null;
};

export type CaribexLabelSize = "1.5x2.25" | "40x60mm" | "2x3" | "2x2" | "4x6" | "a4-12";

function createCaribexLabelCode() {
  if (typeof window !== "undefined" && window.crypto?.getRandomValues) {
    const values = new Uint32Array(1);
    window.crypto.getRandomValues(values);
    return String(values[0] % 100000).padStart(5, "0");
  }
  return String(Math.floor(Math.random() * 100000)).padStart(5, "0");
}

type Props = {
  label: CaribexLabelData;
  onClose: () => void;
  isEs?: boolean;
  mode?: "qr-reprint" | "box";
  labelSize?: CaribexLabelSize;
};

const LABEL_PRINT_SIZES: Record<CaribexLabelSize, { page: string; width: string; height: string; qr: string }> = {
  "1.5x2.25": { page: "1.5in 2.25in", width: "1.5in", height: "2.25in", qr: "0.68in" },
  "40x60mm": { page: "40mm 60mm", width: "40mm", height: "60mm", qr: "24mm" },
  "2x3": { page: "2in 3in", width: "2in", height: "3in", qr: "1.15in" },
  "2x2": { page: "2in 2in", width: "2in", height: "2in", qr: "0.72in" },
  "4x6": { page: "4in 6in", width: "4in", height: "6in", qr: "2.4in" },
  "a4-12": { page: "2.48in 3.86in", width: "2.48in", height: "3.86in", qr: "0.9in" },
};

function escapeHtml(value: string) {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\"/g, "&quot;").replace(/'/g, "&#39;");
}

export default function CaribexLabelPrint({ label, onClose, isEs = false, mode = "box", labelSize = "4x6" }: Props) {
  const [qrCode, setQrCode] = useState("");
  const [labelCode] = useState(createCaribexLabelCode);
  const isQrReprint = mode === "qr-reprint";

  useEffect(() => {
    let mounted = true;
    // Both label modes must scan back to the real shipment tracking number.
    // The internal box code is intentionally printed/displayed separately and
    // must never replace the tracking value in Package Registration.
    const qrPayload = JSON.stringify({ tracking: label.tracking.trim() });
    QRCode.toDataURL(qrPayload, {
      errorCorrectionLevel: "M",
      margin: 2,
      width: 360,
      color: { dark: "#111827", light: "#ffffff" },
    }).then((url) => {
      if (mounted) setQrCode(url);
    }).catch(() => setQrCode(""));
    return () => { mounted = false; };
  }, [isQrReprint, label.boxCode, label.tracking, labelCode]);

  const printLabel = () => {
    if (!qrCode) {
      window.alert(isEs ? "El código QR todavía se está cargando. Espere un momento e inténtelo de nuevo." : "The label QR code is still loading. Please wait a moment and try again.");
      return;
    }
    const printWindow = window.open("", "_blank", "popup,width=700,height=700");
    if (!printWindow) {
      window.alert("Please allow pop-ups for Caribex to print labels. / Permita las ventanas emergentes de Caribex para imprimir etiquetas.");
      return;
    }
    const size = LABEL_PRINT_SIZES[labelSize];
    const code = escapeHtml(label.boxCode || label.tracking);
    const tracking = escapeHtml(label.tracking);
    printWindow.document.open();
    printWindow.document.write(`<!doctype html><html lang="${isEs ? "es" : "en"}><head><meta charset="utf-8"><title>${isEs ? "Etiqueta Caribex" : "Caribex label"}</title><style>
      @page{size:${size.page};margin:0}
      *{box-sizing:border-box}
      html,body{margin:0;padding:0;background:#fff;color:#000;font-family:Arial,Helvetica,sans-serif}
      .label{position:relative;width:${size.width};height:${size.height};margin:0;padding:.16in .38in .18in .18in;border:3px solid #000;text-align:center;display:flex;flex-direction:column;align-items:center;justify-content:space-between;overflow:hidden;color:#000}
      .brand{width:100%;border-bottom:3px solid #000;padding-bottom:.07in;font-size:21px;font-weight:900;letter-spacing:.06em;line-height:1.05}
      .tagline{font-size:9px;font-weight:700;letter-spacing:.08em}
      .code{width:100%;font-size:31px;font-weight:900;line-height:1;word-break:break-all}
      .qr{display:block;width:2.65in;height:2.65in;margin:auto;object-fit:contain;image-rendering:pixelated}
      .qr-group{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:.04in}
      .qr-group .qr{margin:0}
      .under-qr{margin-top:.12in;font-size:27px;font-weight:900;line-height:1;word-break:break-all;width:auto!important;margin-left:0!important;text-align:center}
      .corner-qr{position:absolute;left:.07in;bottom:.07in;width:.65in;height:.65in;object-fit:contain;image-rendering:pixelated}
      .vertical{position:absolute;right:2px;top:1.48in;height:2.8in;display:flex;align-items:center;justify-content:center;font-size:27px;font-weight:900;letter-spacing:.03em;writing-mode:vertical-rl;transform:rotate(180deg)}
      .label[data-size="1.5x2.25"] .qr{width:${LABEL_PRINT_SIZES["1.5x2.25"].qr};height:${LABEL_PRINT_SIZES["1.5x2.25"].qr}}.label[data-size="1.5x2.25"] .brand{font-size:10px}.label[data-size="1.5x2.25"] .code,.label[data-size="1.5x2.25"] .under-qr{font-size:9px;line-height:1.1;overflow-wrap:anywhere}.label[data-size="1.5x2.25"] .under-qr{width:calc(100% - .42in);margin-left:.42in}.label[data-size="1.5x2.25"] .corner-qr{width:.36in;height:.36in;z-index:2;background:#fff}.label[data-size="1.5x2.25"] .vertical{top:.75in;height:1.15in;font-size:11px}
      .label[data-size="40x60mm"] .qr{width:${LABEL_PRINT_SIZES["40x60mm"].qr};height:${LABEL_PRINT_SIZES["40x60mm"].qr}}.label[data-size="40x60mm"] .brand{font-size:11px}.label[data-size="40x60mm"] .code,.label[data-size="40x60mm"] .under-qr{font-size:10px;line-height:1.1;overflow-wrap:anywhere}.label[data-size="40x60mm"] .under-qr{width:calc(100% - .44in);margin-left:.44in}.label[data-size="40x60mm"] .corner-qr{width:.38in;height:.38in;z-index:2;background:#fff}.label[data-size="40x60mm"] .vertical{top:.8in;height:1.2in;font-size:11px}
      .label[data-size="2x3"] .qr{width:${LABEL_PRINT_SIZES["2x3"].qr};height:${LABEL_PRINT_SIZES["2x3"].qr}}.label[data-size="2x3"] .brand{font-size:14px}.label[data-size="2x3"] .code,.label[data-size="2x3"] .under-qr{font-size:12px;line-height:1.1;overflow-wrap:anywhere}.label[data-size="2x3"] .under-qr{width:calc(100% - .48in);margin-left:.48in}.label[data-size="2x3"] .corner-qr{width:.42in;height:.42in;z-index:2;background:#fff}.label[data-size="2x3"] .vertical{top:1.05in;height:1.55in;font-size:13px}
      .label[data-size="2x2"] .qr{width:${LABEL_PRINT_SIZES["2x2"].qr};height:${LABEL_PRINT_SIZES["2x2"].qr}}.label[data-size="2x2"] .brand{font-size:11px}.label[data-size="2x2"] .code,.label[data-size="2x2"] .under-qr{font-size:9px;line-height:1.1;overflow-wrap:anywhere}.label[data-size="2x2"] .under-qr{width:calc(100% - .42in);margin-left:.42in}.label[data-size="2x2"] .corner-qr{width:.36in;height:.36in;z-index:2;background:#fff}.label[data-size="2x2"] .vertical{top:.72in;height:1.05in;font-size:10px}
      ${labelSize === "a4-12" ? `.qr{width:${size.qr};height:${size.qr}}.brand{font-size:15px}.code,.under-qr{font-size:13px}` : ""}
      .label[data-size="1.5x2.25"] .qr-group,.label[data-size="40x60mm"] .qr-group,.label[data-size="2x3"] .qr-group,.label[data-size="2x2"] .qr-group{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:.04in;margin:auto 0 .32in}
      .label[data-size="1.5x2.25"] .qr,.label[data-size="40x60mm"] .qr,.label[data-size="2x3"] .qr,.label[data-size="2x2"] .qr{margin:0}
      .label[data-size="1.5x2.25"] .under-qr,.label[data-size="40x60mm"] .under-qr,.label[data-size="2x3"] .under-qr,.label[data-size="2x2"] .under-qr{margin-top:0!important}
    </style></head><body><article class="label" data-size="${labelSize}"><div class="brand">CARIBEX LOGISTICS GROUP</div><div class="tagline">YOUR CARGO · OUR COMMITMENT</div><div class="code">${code}</div><div class="qr-group"><img class="qr" src="${qrCode}" alt="QR for ${tracking}"><div class="under-qr">${code}</div></div><img class="corner-qr" src="${qrCode}" alt=""></article><script>window.addEventListener('load',function(){var images=Array.from(document.images);Promise.all(images.map(function(image){return image.decode?image.decode().catch(function(){}):Promise.resolve()})).then(function(){window.focus();setTimeout(function(){window.print()},150)})});window.addEventListener('afterprint',function(){window.close()});</script></body></html>`);
    printWindow.document.close();
  };

  return (
    <div className="caribex-label-overlay" role="dialog" aria-modal="true">
      <style>{`
        .caribex-label-overlay { position: fixed; inset: 0; z-index: 100; display: flex; align-items: center; justify-content: center; padding: 1rem; background: rgba(15, 23, 42, .55); }
        .caribex-label-sheet { width: min(420px, 100%); background: #fff; border-radius: 16px; padding: 20px; box-shadow: 0 24px 70px rgba(15,23,42,.3); }
        .caribex-label-card { --label-width: 4in; --label-height: 6in; position: relative; border: 3px solid #000; border-radius: 0; padding: 14px; text-align: center; color: #000; width: var(--label-width); height: var(--label-height); min-height: 0; box-sizing: border-box; margin: 0 auto; overflow: hidden; display: flex; flex-direction: column; align-items: center; justify-content: flex-start; }
        .caribex-label-brand { width: 100%; color: #000; border-bottom: 3px solid #000; padding-bottom: 7px; font-size: 21px; font-weight: 900; letter-spacing: .06em; line-height: 1.05; }
        .caribex-label-tagline { width: 100%; margin-top: 4px; font-size: 9px; font-weight: 700; letter-spacing: .08em; }
        .caribex-label-type { font-size: 21px; font-weight: 900; letter-spacing: .3em; }
        .caribex-label-qr { display: block; width: 2.65in; height: 2.65in; margin: auto; image-rendering: pixelated; }
        .caribex-label-tracking { margin-top: auto; margin-bottom: 0.02in; font-size: 31px; font-weight: 900; letter-spacing: .03em; line-height: 1; word-break: break-all; transform: translateY(-.8in); }
        .caribex-label-under-qr { width: 100%; margin-top: .03in; margin-left: 0; font-size: 27px; font-weight: 900; letter-spacing: .03em; line-height: 1; text-align: center; }
        .caribex-label-qr-group { display: flex; flex-direction: column; align-items: center; align-self: center; justify-content: center; gap: .02in; margin-top: 0; width: 100%; transform: translateY(-.8in); }
        .caribex-label-qr-group .caribex-label-qr { margin-left: auto; margin-right: auto; }
        .caribex-label-corner-qr { position: absolute; left: 6px; bottom: 6px; width: .65in; height: .65in; object-fit: contain; image-rendering: pixelated; }
        .caribex-label-meta { width: 100%; display: flex; justify-content: space-between; border-top: 2px solid #000; padding-top: 6px; font-size: 10px; font-weight: 700; }
        .caribex-label-meta { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin-top: 15px; text-align: left; font-size: 12px; }
        .caribex-label-meta div { padding: 7px; border-radius: 6px; background: #f1f5f9; }
        .caribex-label-meta strong { display: block; margin-bottom: 2px; color: #64748b; font-size: 10px; text-transform: uppercase; }
        .caribex-label-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 14px; }
        .caribex-label-actions button { border: 1px solid #cbd5e1; border-radius: 8px; padding: 9px 14px; cursor: pointer; font-weight: 700; }
        .caribex-label-actions button:last-child { border-color: #0f4c81; background: #0f4c81; color: #fff; }
        @media print {
          body * { visibility: hidden !important; }
          .caribex-label-overlay, .caribex-label-overlay * { visibility: visible !important; }
          .caribex-label-overlay { position: static; padding: 0; background: #fff; }
          .caribex-label-sheet { width: 100%; padding: 0; box-shadow: none; }
          .caribex-label-card { margin: 0 auto; width: var(--label-width); min-height: var(--label-height); }
          .caribex-label-qr { width: 2.65in; height: 2.65in; }
          .caribex-label-actions { display: none; }
        }
        .caribex-label-card[data-size="1.5x2.25"] { --label-width: 1.5in; --label-height: 2.25in; }
        .caribex-label-card[data-size="40x60mm"] { --label-width: 40mm; --label-height: 60mm; }
        .caribex-label-card[data-size="2x3"] { --label-width: 2in; --label-height: 3in; }
        .caribex-label-card[data-size="2x2"] { --label-width: 2in; --label-height: 2in; }
        .caribex-label-card[data-size="4x6"] { --label-width: 4in; --label-height: 6in; }
        .caribex-label-card[data-size="a4-12"] { --label-width: 2.48in; --label-height: 3.86in; padding: .12in .14in; }
        .caribex-label-card[data-size="1.5x2.25"] .caribex-label-qr { width: .68in; height: .68in; }
        .caribex-label-card[data-size="40x60mm"] .caribex-label-qr { width: 24mm; height: 24mm; }
        .caribex-label-card[data-size="2x3"] .caribex-label-qr { width: 1.15in; height: 1.15in; }
        .caribex-label-card[data-size="2x2"] .caribex-label-qr { width: .72in; height: .72in; }
        .caribex-label-card[data-size="a4-12"] .caribex-label-qr { width: .9in; height: .9in; }
        .caribex-label-card[data-size="a4-12"] .caribex-label-brand { font-size: 15px; padding-bottom: 3px; border-bottom-width: 2px; }
        .caribex-label-card[data-size="a4-12"] .caribex-label-tagline { margin-top: 2px; font-size: 6px; letter-spacing: .05em; }
        .caribex-label-card[data-size="a4-12"] .caribex-label-tracking { font-size: 18px; line-height: 1.05; margin-bottom: 2px; transform: translateY(-.35in); }
        .caribex-label-card[data-size="a4-12"] .caribex-label-qr-group { gap: 2px; margin: 0 auto; transform: translateY(-.35in); }
        .caribex-label-card[data-size="a4-12"] .caribex-label-under-qr { margin-top: 2px; font-size: 13px; line-height: 1.05; }
        .caribex-label-card[data-size="a4-12"] .caribex-label-corner-qr { left: .04in; bottom: .04in; width: .32in; height: .32in; }
        .caribex-label-card[data-size="1.5x2.25"] .caribex-label-brand { font-size: 10px; }
        .caribex-label-card[data-size="40x60mm"] .caribex-label-brand { font-size: 11px; }
        .caribex-label-card[data-size="2x3"] .caribex-label-brand { font-size: 14px; }
        .caribex-label-card[data-size="2x2"] .caribex-label-brand { font-size: 11px; }
        .caribex-label-card[data-size="1.5x2.25"] .caribex-label-tracking, .caribex-label-card[data-size="1.5x2.25"] .caribex-label-under-qr { font-size: 9px; line-height: 1.1; overflow-wrap: anywhere; }
        .caribex-label-card[data-size="40x60mm"] .caribex-label-tracking, .caribex-label-card[data-size="40x60mm"] .caribex-label-under-qr { font-size: 10px; line-height: 1.1; overflow-wrap: anywhere; }
        .caribex-label-card[data-size="2x3"] .caribex-label-tracking, .caribex-label-card[data-size="2x3"] .caribex-label-under-qr { font-size: 12px; line-height: 1.1; overflow-wrap: anywhere; }
        .caribex-label-card[data-size="2x2"] .caribex-label-tracking, .caribex-label-card[data-size="2x2"] .caribex-label-under-qr { font-size: 9px; line-height: 1.1; overflow-wrap: anywhere; }
        .caribex-label-card[data-size="1.5x2.25"] .caribex-label-under-qr { width: calc(100% - .42in); margin-left: .42in; }
        .caribex-label-card[data-size="40x60mm"] .caribex-label-under-qr { width: calc(100% - .44in); margin-left: .44in; }
        .caribex-label-card[data-size="2x3"] .caribex-label-under-qr { width: calc(100% - .48in); margin-left: .48in; }
        .caribex-label-card[data-size="2x2"] .caribex-label-under-qr { width: calc(100% - .42in); margin-left: .42in; }
        .caribex-label-card[data-size="1.5x2.25"] .caribex-label-qr-group, .caribex-label-card[data-size="40x60mm"] .caribex-label-qr-group, .caribex-label-card[data-size="2x3"] .caribex-label-qr-group, .caribex-label-card[data-size="2x2"] .caribex-label-qr-group { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: .04in; margin: 0 0 .32in; }
        .caribex-label-card[data-size="1.5x2.25"] .caribex-label-under-qr, .caribex-label-card[data-size="40x60mm"] .caribex-label-under-qr, .caribex-label-card[data-size="2x3"] .caribex-label-under-qr, .caribex-label-card[data-size="2x2"] .caribex-label-under-qr { margin-top: 0 !important; }
        .caribex-label-card[data-size="1.5x2.25"] .caribex-label-corner-qr { width: .36in; height: .36in; z-index: 2; background: #fff; }
        .caribex-label-card[data-size="40x60mm"] .caribex-label-corner-qr { width: .38in; height: .38in; z-index: 2; background: #fff; }
        .caribex-label-card[data-size="2x3"] .caribex-label-corner-qr { width: .42in; height: .42in; z-index: 2; background: #fff; }
        .caribex-label-card[data-size="2x2"] .caribex-label-corner-qr { width: .36in; height: .36in; z-index: 2; background: #fff; }
        .caribex-label-card[data-size="a4-12"] .caribex-label-corner-qr { width: .42in; height: .42in; }
      `}</style>
      <div className="caribex-label-sheet">
        <div className="caribex-label-card" data-size={labelSize}>
          <div className="caribex-label-brand">CARIBEX LOGISTICS GROUP</div>
          <div className="caribex-label-tagline">YOUR CARGO · OUR COMMITMENT</div>
          <div className="caribex-label-tracking">{label.boxCode || label.tracking}</div>
          <div className="caribex-label-qr-group">
            {qrCode ? <img className="caribex-label-qr" src={qrCode} alt={`QR code for ${label.tracking}`} /> : <div style={{ height: 260, display: "grid", placeItems: "center", color: "#64748b" }}>Generating QR…</div>}
            <div className="caribex-label-under-qr">{label.boxCode || label.tracking}</div>
          </div>
          {qrCode && <img className="caribex-label-corner-qr" src={qrCode} alt="" />}
        </div>
        <div className="caribex-label-actions">
          <button type="button" onClick={onClose}>{isEs ? "Cerrar" : "Close"}</button>
          <button type="button" onClick={printLabel}>{isEs ? "Imprimir etiqueta" : "Print label"}</button>
        </div>
      </div>
    </div>
  );
}
