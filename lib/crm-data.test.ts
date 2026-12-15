import test from "node:test";
import assert from "node:assert/strict";
import {
  createCrmSearchTerms,
  hasCrmSearchTerms,
  matchesCrmSearch,
  resolveCrmInvoiceCustomerId,
  summarizeOpenCrmFollowUps,
} from "./crm-data.ts";

const customers = [
  { id: "customer-a", accountNumber: 101, name: "Jordan Lee" },
  { id: "customer-b", accountNumber: 202, name: "Jordan Lee" },
];

test("invoice ownership uses the exact customer ID when available", () => {
  assert.equal(resolveCrmInvoiceCustomerId({
    customerId: "customer-b",
    accountNumber: 101,
    customerName: "Jordan Lee",
  }, customers), "customer-b");
});

test("account number takes priority over duplicate customer names", () => {
  assert.equal(resolveCrmInvoiceCustomerId({
    accountNumber: 202,
    customerName: "Jordan Lee",
  }, customers), "customer-b");
});

test("ambiguous legacy name-only invoices are not assigned to the wrong customer", () => {
  assert.equal(resolveCrmInvoiceCustomerId({
    accountNumber: null,
    customerName: "Jordan Lee",
  }, customers), null);
  assert.equal(resolveCrmInvoiceCustomerId({
    accountNumber: null,
    customerName: " Unique Customer ",
  }, [{ id: "customer-c", accountNumber: 303, name: "Unique Customer" }]), "customer-c");
});

test("one-character customer input is ignored when the invoice search is valid", () => {
  const terms = createCrmSearchTerms("J", "004");
  assert.deepEqual(terms, { customer: "", invoice: "004" });
  assert.equal(matchesCrmSearch({
    customer: ["Jordan Lee", 101],
    invoiceNumbers: ["INV-2026-004"],
  }, terms), true);
  assert.equal(matchesCrmSearch({
    customer: ["Jordan Lee", 101],
    invoiceNumbers: ["INV-2026-014"],
  }, terms), false);
});

test("one-character invoice input is ignored when the customer search is valid", () => {
  const terms = createCrmSearchTerms("Jordan", "1");
  assert.deepEqual(terms, { customer: "jordan", invoice: "" });
  assert.equal(matchesCrmSearch({ customer: ["Jordan Lee"] }, terms), true);
});

test("search requires at least two characters across the active search fields", () => {
  const terms = createCrmSearchTerms(" J ", " 4 ");
  assert.equal(hasCrmSearchTerms(terms), false);
  assert.equal(matchesCrmSearch({ customer: ["Jordan Lee"], invoiceNumbers: ["INV-4"] }, terms), false);
});

test("two valid search fields are combined and customer search includes tracking numbers", () => {
  const terms = createCrmSearchTerms("ZX-77", "004");
  assert.equal(matchesCrmSearch({
    customer: ["Jordan Lee"],
    trackingNumbers: ["ZX-7701"],
    invoiceNumbers: ["INV-2026-004"],
  }, terms), true);
  assert.equal(matchesCrmSearch({
    customer: ["Jordan Lee"],
    trackingNumbers: ["ZX-7701"],
    invoiceNumbers: ["INV-2026-014"],
  }, terms), false);
});

test("Follow-ups counts only open or in-progress CRM task rows", () => {
  const summary = summarizeOpenCrmFollowUps([
    { customer_id: "customer-a", status: "OPEN" },
    { customer_id: "customer-a", status: "IN_PROGRESS" },
    { customer_id: "customer-b", status: "COMPLETED" },
    { customer_id: null, status: "CANCELLED" },
  ]);
  assert.equal(summary.taskCount, 2);
  assert.deepEqual(Array.from(summary.customerIds), ["customer-a"]);
});
