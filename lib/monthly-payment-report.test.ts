import test from "node:test";
import assert from "node:assert/strict";
import { buildMonthlyPaymentCsv, summarizeMonthlyPayments, type MonthlyPaymentEntry } from "./monthly-payment-report.ts";

const entries: MonthlyPaymentEntry[] = [
  { id: "p1", invoice_id: "invoice-1", entry_type: "PAYMENT", amount: 125.5, method: "cash", reference: "A,1", notes: "Paid \"in full\"", payment_date: "2026-11-02", created_at: "2026-11-02T12:00:00Z" },
  { id: "r1", invoice_id: "invoice-1", entry_type: "REVERSAL", amount: 25.5, method: "cash", reference: null, notes: null, payment_date: "2026-11-03", created_at: "2026-11-03T12:00:00Z" },
];

test("monthly payment summary separates payments, reversals, and net amount", () => {
  assert.deepEqual(summarizeMonthlyPayments(entries), {
    recordCount: 2,
    paymentCount: 1,
    reversalCount: 1,
    paymentAmount: 125.5,
    reversalAmount: 25.5,
    netAmount: 100,
  });
});

test("monthly payment CSV escapes commas, quotes, and missing values", () => {
  const csv = buildMonthlyPaymentCsv(entries);
  assert.match(csv, /^\uFEFF"Payment date","Invoice ID","Entry type","Amount"/);
  assert.match(csv, /"A,1","Paid ""in full"""/);
  assert.match(csv, /"2026-11-03","invoice-1","REVERSAL","25\.50","cash","",""/);
});
