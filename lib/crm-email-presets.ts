export type CrmMessageTemplate = "CUSTOM" | "THANK_YOU_PAYMENT" | "UNPAID_INVOICE" | "BOXES_READY";
export type CrmMessageLanguage = "EN" | "ES";

export type CrmMessageTemplateOptions = {
  include_unpaid_invoices: boolean;
  include_pickup_boxes: boolean;
};

export type CrmPresetInvoice = {
  invoiceNumber?: string | null;
  tracking: string;
  balance: number;
};

export type CrmPresetPickupBox = {
  tracking: string;
  description?: string | null;
};

export type CrmPresetMessage = { subject: string; body: string };
const MAX_MESSAGE_BODY_LENGTH = 10_000;

function money(value: number) {
  const amount = Number.isFinite(value) ? Math.max(0, value) : 0;
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(amount);
}

function cleanLine(value: unknown, fallback: string, maximum = 160) {
  const line = String(value ?? "").replace(/[\r\n\t]+/g, " ").replace(/\s{2,}/g, " ").trim().slice(0, maximum);
  return line || fallback;
}

export function buildCrmPresetMessage(
  template: Exclude<CrmMessageTemplate, "CUSTOM">,
  customerName: string,
  options: CrmMessageTemplateOptions,
  unpaidInvoices: CrmPresetInvoice[] = [],
  pickupBoxes: CrmPresetPickupBox[] = [],
  language: CrmMessageLanguage = "EN",
): CrmPresetMessage {
  const name = cleanLine(customerName, "Customer", 150);
  const isSpanish = language === "ES";
  const subject = template === "THANK_YOU_PAYMENT"
    ? (isSpanish ? "Gracias por su pago" : "Thank you for your payment")
    : template === "UNPAID_INVOICE"
      ? (isSpanish ? `Facturas pendientes de pago - ${name}` : `Your unpaid invoices - ${name}`)
      : (isSpanish ? `Cajas listas para recoger - ${name}` : `Boxes waiting for pickup - ${name}`);
  const includeUnpaid = options.include_unpaid_invoices;
  const includePickup = template === "BOXES_READY" || options.include_pickup_boxes;
  const lines = [
    isSpanish ? `Hola ${name},` : `Hello ${name},`,
    "",
    template === "THANK_YOU_PAYMENT"
      ? (isSpanish ? "Gracias por su pago. Agradecemos su preferencia." : "Thank you for your payment. We appreciate your business.")
      : template === "UNPAID_INVOICE"
        ? includeUnpaid
          ? (isSpanish ? "Nuestros registros muestran facturas pendientes en su cuenta. Consulte los saldos a continuación." : "Our records show that your account has unpaid invoices. Please review the balances below.")
          : (isSpanish ? "Le escribimos sobre un saldo pendiente. Comuníquese con Caribex Logistics si necesita ayuda con su cuenta." : "We are contacting you about an unpaid balance. Please contact Caribex Logistics if you need help with your account.")
        : (isSpanish ? "Los siguientes paquetes están listos para recoger:" : "The following packages are ready for pickup:"),
  ];

  if (includeUnpaid) {
    lines.push("", isSpanish ? "Facturas pendientes:" : "Unpaid invoices:");
    const rows = unpaidInvoices.slice(0, 100);
    if (!rows.length) {
      lines.push(isSpanish ? "Actualmente no aparecen facturas pendientes en su cuenta." : "No unpaid invoices are currently showing on your account.");
    } else {
      rows.forEach((invoice) => {
        const invoiceNumber = cleanLine(invoice.invoiceNumber, isSpanish ? "Número de factura no registrado" : "Invoice number not recorded");
        const tracking = cleanLine(invoice.tracking, isSpanish ? "Número de rastreo no registrado" : "Tracking number not recorded");
        lines.push(isSpanish
          ? `• ${invoiceNumber} (rastreo ${tracking}) — saldo pendiente ${money(invoice.balance)}`
          : `• ${invoiceNumber} (tracking ${tracking}) — balance due ${money(invoice.balance)}`);
      });
      if (unpaidInvoices.length > rows.length) {
        lines.push(isSpanish ? `Y ${unpaidInvoices.length - rows.length} facturas pendientes más.` : `Plus ${unpaidInvoices.length - rows.length} more unpaid invoices.`);
      }
    }
  }

  if (includePickup) {
    lines.push("", isSpanish ? "Paquetes listos para recoger:" : "Boxes ready for pickup:");
    const rows = pickupBoxes.slice(0, 100);
    if (!rows.length) {
      lines.push(isSpanish ? "Actualmente no aparecen paquetes listos para recoger." : "No boxes are currently showing as ready for pickup.");
    } else {
      rows.forEach((box) => {
        const tracking = cleanLine(box.tracking, isSpanish ? "Número de rastreo no registrado" : "Tracking number not recorded");
        const description = String(box.description ?? "").replace(/[\r\n\t]+/g, " ").trim().slice(0, 120);
        lines.push(`• ${tracking}${description ? ` — ${description}` : ""}`);
      });
      if (pickupBoxes.length > rows.length) {
        lines.push(isSpanish ? `Y ${pickupBoxes.length - rows.length} paquetes listos para recoger más.` : `Plus ${pickupBoxes.length - rows.length} more boxes ready for pickup.`);
      }
    }
  }

  lines.push("", isSpanish ? "Caribex Logistics Group" : "Caribex Logistics Group");
  const body = lines.join("\n");
  if (body.length <= MAX_MESSAGE_BODY_LENGTH) return { subject, body };
  const suffix = isSpanish
    ? "\n\nSe omitieron detalles adicionales. Comuníquese con Caribex Logistics para obtener la información completa."
    : "\n\nAdditional account details were omitted. Contact Caribex Logistics for the full details.";
  let shortened = body.slice(0, MAX_MESSAGE_BODY_LENGTH - suffix.length);
  const lastLineBreak = shortened.lastIndexOf("\n");
  if (lastLineBreak > 0) shortened = shortened.slice(0, lastLineBreak);
  return { subject, body: `${shortened}${suffix}` };
}
