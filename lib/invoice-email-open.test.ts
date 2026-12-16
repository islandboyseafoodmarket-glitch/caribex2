import test from "node:test";
import assert from "node:assert/strict";
import { buildInvoiceEmailOpenPixelUrl, createInvoiceEmailOpenToken, hashInvoiceEmailOpenToken } from "./invoice-email-open.ts";

test("invoice open tokens are high-entropy hex strings stored only as hashes", () => {
  const token = createInvoiceEmailOpenToken();
  assert.match(token, /^[a-f0-9]{64}$/);
  const digest = hashInvoiceEmailOpenToken(token);
  assert.match(digest || "", /^[a-f0-9]{64}$/);
  assert.notEqual(digest, token);
  assert.equal(hashInvoiceEmailOpenToken(token), digest);
});

test("invoice open token hashing rejects malformed tokens", () => {
  assert.equal(hashInvoiceEmailOpenToken("not-a-token"), null);
  assert.equal(hashInvoiceEmailOpenToken("a".repeat(63)), null);
  assert.equal(hashInvoiceEmailOpenToken("g".repeat(64)), null);
});

test("invoice open pixel URL targets only the invoice tracking endpoint", () => {
  const token = "a".repeat(64);
  assert.equal(
    buildInvoiceEmailOpenPixelUrl(token),
    `https://www.caribexlogisticsgroup.com/api/invoice-email-open?token=${token}`,
  );
});
