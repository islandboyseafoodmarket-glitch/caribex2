import test from "node:test";
import assert from "node:assert/strict";
import { formatInvoiceNumber } from "./invoice-number.ts";

test("formats invoice numbers with account, Honduras date, and sequence", () => {
  assert.equal(formatInvoiceNumber(304, "2026-12-08T05:00:00.000Z", 300), "#INV-304-12072026-300");
});

test("rejects sequences below the requested starting number", () => {
  assert.throws(() => formatInvoiceNumber(304, "2026-12-08T12:00:00.000Z", 299), /start at 300/);
});
