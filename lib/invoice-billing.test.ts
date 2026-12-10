import assert from "node:assert/strict";
import test from "node:test";
import { invoiceEmailDecision } from "./invoice-email.ts";
import { calculateWorkflowBilling } from "./workflow-billing.ts";

const ACCOUNT_TYPES = ["Personal", "Business", "Developer / Builder — Prepaid"] as const;

test("all account types use the standard package rate and handling fee", () => {
  for (const accountType of ACCOUNT_TYPES) {
    const billing = calculateWorkflowBilling({ tipo_paquete: "PACKAGE" });
    assert.deepEqual(
      billing && { subtotal: billing.subtotal, tax: billing.tax, total: billing.total },
      { subtotal: 18, tax: 2.7, total: 20.7 },
      accountType,
    );
  }
});

test("all account types calculate a 25 x 25 x 25 box at the current $18.00 rate", () => {
  for (const accountType of ACCOUNT_TYPES) {
    const billing = calculateWorkflowBilling({ tipo_paquete: "BOX", alto: 25, ancho: 25, largo: 25 });
    assert.ok(billing, accountType);
    assert.equal(billing.subtotal, 162.76, accountType);
    assert.equal(billing.tax, 24.41, accountType);
    assert.equal(billing.total, 187.17, accountType);
  }
});

test("billing includes signed extra charges and does not lose cents to intermediate rounding", () => {
  const billing = calculateWorkflowBilling({
    tipo_paquete: "PACKAGE",
    cargos_adicionales: "Storage fees (daily) (+$10.00), Business Discount (10%) (-$2.85)",
  });
  assert.ok(billing);
  assert.equal(billing.subtotal, 25.15);
  assert.equal(billing.tax, 3.77);
  assert.equal(billing.total, 28.92);
});

test("invalid box dimensions do not create a billable total", () => {
  assert.equal(calculateWorkflowBilling({ tipo_paquete: "BOX", alto: 25, ancho: 25 }), null);
});

test("invoice email eligibility allows every account type when the invoice is ready", () => {
  for (const accountType of ACCOUNT_TYPES) {
    assert.deepEqual(
      invoiceEmailDecision({
        accountType,
        invoiceReady: true,
        invoiceStatus: "PENDING",
        approvalStatus: "APPROVED",
        customerEmail: `${accountType.toLowerCase().replace(/[^a-z]+/g, "-")}@example.invalid`,
        total: 21.27,
      }),
      { send: true },
      accountType,
    );
  }
});

test("invoice email eligibility blocks incomplete or unsafe sends with clear reasons", () => {
  const held = invoiceEmailDecision({ invoiceReady: false, pendingShipments: ["CBX-2"], total: 21.27 });
  assert.equal(held.send, false);
  if (!held.send) assert.match(held.reason, /CBX-2/);
  assert.equal(invoiceEmailDecision({ invoiceReady: true, invoiceStatus: "SENT", approvalStatus: "APPROVED", customerEmail: "a@example.invalid", total: 21.27 }).send, false);
  assert.equal(invoiceEmailDecision({ invoiceReady: true, invoiceStatus: "PENDING", approvalStatus: "PENDING", customerEmail: "a@example.invalid", total: 21.27 }).send, false);
  assert.equal(invoiceEmailDecision({ invoiceReady: true, invoiceStatus: "PENDING", approvalStatus: "APPROVED", customerEmail: "", total: 21.27 }).send, false);
  assert.equal(invoiceEmailDecision({ invoiceReady: true, invoiceStatus: "PENDING", approvalStatus: "APPROVED", customerEmail: "a@example.invalid", total: 0 }).send, false);
});
