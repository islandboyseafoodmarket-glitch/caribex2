import assert from "node:assert/strict";
import test from "node:test";
import { buildConsolidationFeeSummary, formatInvoiceServiceDate, getInvoiceServiceDate, invalidStaffInvoiceChargeLines, parseInvoiceChargeLine } from "./invoice-pricing.ts";

test("uses the selected invoice date for manual invoices", () => {
  assert.equal(getInvoiceServiceDate({
    isManualInvoice: true,
    invoiceDate: "2026-12-08",
    createdAt: "2026-12-09T02:00:00.000Z",
  }), "2026-12-08");
});

test("uses the container date for shipment invoices", () => {
  assert.equal(getInvoiceServiceDate({
    isManualInvoice: false,
    containerCreatedAt: "2026-12-06T18:00:00.000Z",
    shipmentDate: "2026-12-01T16:00:00.000Z",
    createdAt: "2026-11-30T16:00:00.000Z",
  }), "2026-12-06T18:00:00.000Z");
});

test("formats date-only invoice dates without changing the calendar day", () => {
  assert.equal(formatInvoiceServiceDate("2026-12-08"), "12/08/2026");
});

test("allows Staff only the existing preset and catalog prices", () => {
  assert.deepEqual(invalidStaffInvoiceChargeLines([
    "Forklift charge (+$100.00)",
    "Washer / dryer / stove (+$350.00)",
    "Consolidation × 2 (+$5.00)",
  ]), []);
  assert.deepEqual(invalidStaffInvoiceChargeLines([
    "Forklift charge (+$101.00)",
    "Unlisted fee (+$20.00)",
  ]), ["Forklift charge (+$101.00)", "Unlisted fee (+$20.00)"]);
});

test("uses the entered manual charge amount and removes stale preset-price hints", () => {
  assert.deepEqual(parseInvoiceChargeLine("Consolidation fee ($2.5) (+$2.00)"), {
    description: "Consolidation fee",
    amount: 2,
  });
  assert.deepEqual(parseInvoiceChargeLine("Forklift charge ($100) (+$85.00)"), {
    description: "Forklift charge",
    amount: 85,
  });
});

test("returns no consolidation line when there are no child packages", () => {
  assert.equal(buildConsolidationFeeSummary([]), null);
});

test("groups child consolidation fees without including unrelated charges", () => {
  assert.deepEqual(buildConsolidationFeeSummary([
    { cargos_adicionales: "Consolidation fee ($2.5), Oversize ($10.00)" },
    { cargos_adicionales: "Consolidation fee ($2.50)" },
  ]), {
    description: "Consolidation fee",
    amount: 5,
    count: 2,
  });
});

test("counts all children even when a child has no saved fee line", () => {
  assert.deepEqual(buildConsolidationFeeSummary([
    { cargos_adicionales: "" },
    { cargos_adicionales: "Consolidation fee ($2.50)" },
    { cargos_adicionales: null },
  ]), {
    description: "Consolidation fee",
    amount: 2.5,
    count: 3,
  });
});
