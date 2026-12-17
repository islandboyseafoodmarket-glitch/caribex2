import assert from "node:assert/strict";
import test from "node:test";
import { buildCrmCustomerEmailHtml, escapeCrmEmailHtml, validateCrmMessageBody, validateCrmMessageSubject } from "./crm-email.ts";
import { buildCrmEmailOpenPixelUrl, createCrmEmailOpenToken, hashCrmEmailOpenToken } from "./crm-email-open.ts";
import { buildCrmPresetMessage } from "./crm-email-presets.ts";

test("CRM email HTML escapes customer-controlled names and message content", () => {
  const html = buildCrmCustomerEmailHtml("<script>alert(1)</script> & Co\nHello <img src=x onerror=alert(1)>\nThanks & regards");
  assert.equal(html.includes("<script>"), false);
  assert.equal(html.includes("<img"), false);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt; &amp; Co/);
  assert.match(html, /Hello &lt;img src=x onerror=alert\(1\)&gt;\nThanks &amp; regards/);
});

test("CRM email HTML escaping covers all HTML-significant characters", () => {
  assert.equal(escapeCrmEmailHtml(`&<>\"'`), "&amp;&lt;&gt;&quot;&#39;");
});

test("CRM email HTML includes an escaped open-tracking pixel only when supplied", () => {
  const token = createCrmEmailOpenToken("message-301");
  const pixelUrl = buildCrmEmailOpenPixelUrl(token);
  const html = buildCrmCustomerEmailHtml("Hello Ava,", pixelUrl);
  assert.match(html, /api\/crm-email-open\?token=/);
  assert.equal(html.includes("width=\"1\" height=\"1\""), true);
  assert.equal((html.match(/Hello Ava,/g) || []).length, 1);
  assert.equal(buildCrmCustomerEmailHtml("Hello Ava,").includes("crm-email-open"), false);
});

test("CRM open tokens are stable per message and stored as SHA-256 hashes", () => {
  const first = createCrmEmailOpenToken("message-301");
  const second = createCrmEmailOpenToken("message-301");
  assert.equal(first, second);
  assert.match(first, /^[a-f0-9]{64}$/);
  assert.match(hashCrmEmailOpenToken(first) || "", /^[a-f0-9]{64}$/);
  assert.equal(hashCrmEmailOpenToken("not-a-token"), null);
});

test("CRM email subject validation trims and rejects empty, long, or multiline subjects", () => {
  assert.equal(validateCrmMessageSubject("  Shipment update  "), null);
  assert.equal(validateCrmMessageSubject("  "), "A subject is required");
  assert.equal(validateCrmMessageSubject("a".repeat(201)), "Subject must be 200 characters or fewer");
  assert.equal(validateCrmMessageSubject("First line\nBcc: victim@example.com"), "Subject cannot contain line breaks");
});

test("CRM email body validation trims and enforces the 10,000-character limit", () => {
  assert.equal(validateCrmMessageBody(" Hello customer "), null);
  assert.equal(validateCrmMessageBody(" \n "), "A message from 1 to 10,000 characters is required");
  assert.equal(validateCrmMessageBody("a".repeat(10_001)), "Message must be 10,000 characters or fewer");
});

test("thank-you preset uses its subject and adds unpaid invoices and pickup boxes only when selected", () => {
  const message = buildCrmPresetMessage("THANK_YOU_PAYMENT", "Ava Customer", {
    include_unpaid_invoices: true,
    include_pickup_boxes: true,
  }, [{ invoiceNumber: "CBX-104", tracking: "TRK-1", balance: 42.5 }], [{ tracking: "TRK-2", description: "Box · ready for pickup" }]);
  assert.equal(message.subject, "Thank you for your payment");
  assert.match(message.body, /Thank you for your payment/);
  assert.match(message.body, /CBX-104 \(tracking TRK-1\) — balance due \$42\.50/);
  assert.match(message.body, /Boxes ready for pickup:[\s\S]*TRK-2 — Box · ready for pickup/);
  assert.doesNotMatch(message.body, /payment link/i);
});

test("unpaid-invoice preset uses the requested subject and can include both optional sections", () => {
  const message = buildCrmPresetMessage("UNPAID_INVOICE", "Ava Customer", {
    include_unpaid_invoices: true,
    include_pickup_boxes: true,
  }, [{ invoiceNumber: null, tracking: "TRK-3", balance: 18 }], [{ tracking: "TRK-4" }]);
  assert.equal(message.subject, "Your unpaid invoices - Ava Customer");
  assert.match(message.body, /account has unpaid invoices/);
  assert.match(message.body, /Invoice number not recorded \(tracking TRK-3\) — balance due \$18\.00/);
  assert.match(message.body, /Boxes ready for pickup:[\s\S]*TRK-4/);
});

test("pickup-ready preset always includes ready boxes without payment links", () => {
  const message = buildCrmPresetMessage("BOXES_READY", "Ava Customer", {
    include_unpaid_invoices: false,
    include_pickup_boxes: false,
  }, [], [{ tracking: "TRK-READY" }]);
  assert.equal(message.subject, "Boxes waiting for pickup - Ava Customer");
  assert.match(message.body, /TRK-READY/);
  assert.doesNotMatch(message.body, /payment link|Pay here/i);
});

test("Spanish presets localize subjects and body sections", () => {
  const invoiceMessage = buildCrmPresetMessage("UNPAID_INVOICE", "Ava Customer", {
    include_unpaid_invoices: true,
    include_pickup_boxes: false,
  }, [{ invoiceNumber: "CBX-20", tracking: "TRK-20", balance: 23 }], [], "ES");
  assert.equal(invoiceMessage.subject, "Facturas pendientes de pago - Ava Customer");
  assert.match(invoiceMessage.body, /Hola Ava Customer/);
  assert.match(invoiceMessage.body, /Facturas pendientes:/);
  assert.match(invoiceMessage.body, /saldo pendiente \$23\.00/);

  const pickupMessage = buildCrmPresetMessage("BOXES_READY", "Ava Customer", {
    include_unpaid_invoices: false,
    include_pickup_boxes: false,
  }, [], [{ tracking: "TRK-READY" }], "ES");
  assert.equal(pickupMessage.subject, "Cajas listas para recoger - Ava Customer");
  assert.match(pickupMessage.body, /Paquetes listos para recoger:[\s\S]*TRK-READY/);
});

test("preset omits invoice and pickup sections when the checkboxes are off", () => {
  const message = buildCrmPresetMessage("THANK_YOU_PAYMENT", "Ava", {
    include_unpaid_invoices: false,
    include_pickup_boxes: false,
  }, [{ invoiceNumber: "CBX-5", tracking: "TRK-5", balance: 20 }], [{ tracking: "TRK-6" }]);
  assert.equal(message.subject, "Thank you for your payment");
  assert.doesNotMatch(message.body, /Unpaid invoices:/);
  assert.doesNotMatch(message.body, /Boxes ready for pickup:/);
  assert.doesNotMatch(message.body, /TRK-5|TRK-6/);
});

test("preset rendering caps long lists and sanitizes line breaks in customer data", () => {
  const invoices = Array.from({ length: 102 }, (_, index) => ({ invoiceNumber: `INV-${index}`, tracking: "TRK-1\nInjected content", balance: 5 }));
  const message = buildCrmPresetMessage("UNPAID_INVOICE", "Ava\nCustomer", {
    include_unpaid_invoices: true,
    include_pickup_boxes: false,
  }, invoices);
  assert.match(message.body, /Hello Ava Customer,/);
  assert.doesNotMatch(message.body, /TRK-1\nInjected content/);
  assert.match(message.body, /Plus 2 more unpaid invoices/);
});

test("preset message stays within the 10,000-character send limit for unusually long records", () => {
  const invoices = Array.from({ length: 100 }, (_, index) => ({ invoiceNumber: `INV-${index}`, tracking: "T".repeat(220), balance: 5 }));
  const message = buildCrmPresetMessage("UNPAID_INVOICE", "Ava Customer", {
    include_unpaid_invoices: true,
    include_pickup_boxes: false,
  }, invoices);
  assert.ok(message.body.length <= 10_000);
  assert.match(message.body, /Additional account details were omitted/);
});
