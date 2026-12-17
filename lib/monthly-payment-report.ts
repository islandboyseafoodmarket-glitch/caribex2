import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import ExcelJS from "exceljs";

export type MonthlyPaymentEntry = {
  id: string;
  invoice_id: string;
  entry_type: "PAYMENT" | "REVERSAL";
  amount: number;
  method: string | null;
  reference: string | null;
  notes: string | null;
  payment_date: string | null;
  created_at: string;
};

export type MonthlyPaymentSummary = {
  recordCount: number;
  paymentCount: number;
  reversalCount: number;
  paymentAmount: number;
  reversalAmount: number;
  netAmount: number;
};

export function summarizeMonthlyPayments(entries: MonthlyPaymentEntry[]): MonthlyPaymentSummary {
  const paymentAmount = entries.filter((entry) => entry.entry_type === "PAYMENT").reduce((sum, entry) => sum + entry.amount, 0);
  const reversalAmount = entries.filter((entry) => entry.entry_type === "REVERSAL").reduce((sum, entry) => sum + entry.amount, 0);
  return {
    recordCount: entries.length,
    paymentCount: entries.filter((entry) => entry.entry_type === "PAYMENT").length,
    reversalCount: entries.filter((entry) => entry.entry_type === "REVERSAL").length,
    paymentAmount: Math.round(paymentAmount * 100) / 100,
    reversalAmount: Math.round(reversalAmount * 100) / 100,
    netAmount: Math.round((paymentAmount - reversalAmount) * 100) / 100,
  };
}

function csvValue(value: unknown) {
  return `"${String(value ?? "").replaceAll('"', '""')}"`;
}

export function buildMonthlyPaymentCsv(entries: MonthlyPaymentEntry[]) {
  const header = ["Payment date", "Invoice ID", "Entry type", "Amount", "Method", "Reference", "Notes", "Created at"];
  const rows = entries.map((entry) => [entry.payment_date, entry.invoice_id, entry.entry_type, entry.amount.toFixed(2), entry.method, entry.reference, entry.notes, entry.created_at]);
  return `\uFEFF${[header, ...rows].map((row) => row.map(csvValue).join(",")).join("\n")}\n`;
}

export async function buildMonthlyPaymentXlsx(entries: MonthlyPaymentEntry[]) {
  const workbook = new ExcelJS.Workbook();
  const worksheet = workbook.addWorksheet("Active payments");
  worksheet.columns = [
    { header: "Payment date", key: "payment_date", width: 16 },
    { header: "Invoice ID", key: "invoice_id", width: 38 },
    { header: "Entry type", key: "entry_type", width: 14 },
    { header: "Amount", key: "amount", width: 14 },
    { header: "Method", key: "method", width: 18 },
    { header: "Reference", key: "reference", width: 24 },
    { header: "Notes", key: "notes", width: 38 },
    { header: "Created at", key: "created_at", width: 28 },
  ];
  entries.forEach((entry) => worksheet.addRow(entry));
  worksheet.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
  worksheet.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF0F4C81" } };
  worksheet.getColumn("amount").numFmt = "$#,##0.00;[Red]-$#,##0.00";
  worksheet.views = [{ state: "frozen", ySplit: 1 }];
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

function money(value: number) {
  return `$${value.toFixed(2)}`;
}

function addWrappedText(page: ReturnType<PDFDocument["addPage"]>, font: Awaited<ReturnType<PDFDocument["embedFont"]>>, text: string, x: number, y: number, maxWidth: number, size = 9) {
  const words = text.split(/\s+/);
  let line = "";
  const lines: string[] = [];
  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word;
    if (font.widthOfTextAtSize(candidate, size) > maxWidth && line) { lines.push(line); line = word; } else line = candidate;
  }
  if (line) lines.push(line);
  lines.forEach((value, index) => page.drawText(value, { x, y: y - index * (size + 3), size, font, color: rgb(0.12, 0.15, 0.2) }));
  return y - lines.length * (size + 3);
}

export async function buildMonthlyPaymentPdf(periodStart: string, periodEnd: string, entries: MonthlyPaymentEntry[]) {
  const summary = summarizeMonthlyPayments(entries);
  const document = await PDFDocument.create();
  const regular = await document.embedFont(StandardFonts.Helvetica);
  const bold = await document.embedFont(StandardFonts.HelveticaBold);
  let page = document.addPage([842, 595]);
  let y = 555;
  const startPage = () => { page = document.addPage([842, 595]); y = 555; };
  const drawHeader = () => {
    page.drawText("Caribex Monthly Payment Closing", { x: 34, y, size: 18, font: bold, color: rgb(0.06, 0.3, 0.5) });
    y -= 27;
    page.drawText(`Period: ${periodStart} through ${periodEnd}`, { x: 34, y, size: 10, font: regular });
    y -= 17;
    page.drawText(`Records: ${summary.recordCount}   Payments: ${summary.paymentCount} (${money(summary.paymentAmount)})   Reversals: ${summary.reversalCount} (${money(summary.reversalAmount)})   Net: ${money(summary.netAmount)}`, { x: 34, y, size: 9, font: bold });
    y -= 25;
    ["Date", "Invoice ID", "Type", "Amount", "Method", "Reference", "Notes"].forEach((label, index) => page.drawText(label, { x: [34, 112, 302, 370, 435, 510, 610][index], y, size: 8, font: bold }));
    y -= 13;
  };
  drawHeader();
  for (const entry of entries) {
    if (y < 38) { startPage(); drawHeader(); }
    const nextY = addWrappedText(page, regular, `${entry.payment_date || ""}`, 34, y, 68, 7);
    addWrappedText(page, regular, entry.invoice_id, 112, y, 180, 7);
    addWrappedText(page, regular, entry.entry_type, 302, y, 60, 7);
    addWrappedText(page, regular, money(entry.amount), 370, y, 60, 7);
    addWrappedText(page, regular, entry.method || "", 435, y, 70, 7);
    addWrappedText(page, regular, entry.reference || "", 510, y, 90, 7);
    const notesBottom = addWrappedText(page, regular, entry.notes || "", 610, y, 195, 7);
    y = Math.min(nextY, notesBottom) - 5;
  }
  return Buffer.from(await document.save());
}
