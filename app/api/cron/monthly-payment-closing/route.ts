import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import {
  buildMonthlyPaymentCsv,
  buildMonthlyPaymentPdf,
  buildMonthlyPaymentXlsx,
  summarizeMonthlyPayments,
  type MonthlyPaymentEntry,
} from "@/lib/monthly-payment-report";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

function supabaseAdmin() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Supabase server environment variables are missing");
  return createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } });
}

function previousMonthPeriod(now = new Date()) {
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth();
  const periodStart = new Date(Date.UTC(year, month - 1, 1));
  const periodEnd = new Date(Date.UTC(year, month, 0));
  const iso = (value: Date) => value.toISOString().slice(0, 10);
  return { periodStart: iso(periodStart), periodEnd: iso(periodEnd), monthKey: iso(periodStart).slice(0, 7) };
}

function authorized(request: Request) {
  const configured = process.env.CRON_SECRET?.trim();
  if (!configured) return false;
  const authorization = request.headers.get("authorization") || "";
  return authorization === `Bearer ${configured}` || request.headers.get("x-cron-secret") === configured;
}

export async function GET(request: Request) {
  if (!authorized(request)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { periodStart, periodEnd, monthKey } = previousMonthPeriod();
  const supabase = supabaseAdmin();
  const { data: existing, error: existingError } = await supabase
    .from("monthly_payment_report_archives")
    .select("id, period_start, period_end, storage_paths, record_count")
    .eq("period_start", periodStart)
    .eq("period_end", periodEnd)
    .maybeSingle();
  if (existingError && !/does not exist|schema cache/i.test(existingError.message)) throw existingError;
  if (existing) return NextResponse.json({ status: "already_archived", archive: existing });

  const { data: rows, error: rowsError } = await supabase
    .from("invoice_payment_entries")
    .select("id, invoice_id, entry_type, amount, method, reference, notes, payment_date, created_at")
    .gte("payment_date", periodStart)
    .lte("payment_date", periodEnd)
    .in("entry_type", ["PAYMENT", "REVERSAL"])
    .order("payment_date", { ascending: true })
    .order("created_at", { ascending: true })
    .order("id", { ascending: true });
  if (rowsError) throw rowsError;
  const entries = (rows || []).map((row) => ({ ...row, amount: Number(row.amount || 0) })) as MonthlyPaymentEntry[];
  const summary = summarizeMonthlyPayments(entries);
  const prefix = `monthly/${monthKey}/caribex-payment-closing-${monthKey}`;
  const files = {
    pdf: `${prefix}.pdf`,
    csv: `${prefix}.csv`,
    xlsx: `${prefix}.xlsx`,
  };
  const storage = supabase.storage.from("monthly-payment-reports");
  const uploads = [
    storage.upload(files.pdf, await buildMonthlyPaymentPdf(periodStart, periodEnd, entries), { contentType: "application/pdf", upsert: false }),
    storage.upload(files.csv, Buffer.from(buildMonthlyPaymentCsv(entries), "utf8"), { contentType: "text/csv; charset=utf-8", upsert: false }),
    storage.upload(files.xlsx, await buildMonthlyPaymentXlsx(entries), { contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", upsert: false }),
  ];
  const uploadResults = await Promise.all(uploads);
  const uploadError = uploadResults.find((result) => result.error)?.error;
  if (uploadError) {
    await storage.remove(Object.values(files));
    throw uploadError;
  }

  const { data: archive, error: archiveError } = await supabase
    .from("monthly_payment_report_archives")
    .insert({ period_start: periodStart, period_end: periodEnd, generated_by: "monthly_payment_closing_cron", record_count: summary.recordCount, payment_count: summary.paymentCount, reversal_count: summary.reversalCount, payment_amount: summary.paymentAmount, reversal_amount: summary.reversalAmount, net_amount: summary.netAmount, storage_paths: files })
    .select("id, period_start, period_end, generated_at, record_count, payment_count, reversal_count, payment_amount, reversal_amount, net_amount, storage_paths")
    .single();
  if (archiveError) {
    if (archiveError.code === "23505") return NextResponse.json({ status: "already_archived", periodStart, periodEnd });
    await storage.remove(Object.values(files));
    throw archiveError;
  }
  return NextResponse.json({ status: "archived", archive });
}
