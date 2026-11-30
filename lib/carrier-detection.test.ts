import test from "node:test";
import assert from "node:assert/strict";
import { detectCarrier, validateTrackingNumber } from "../app/lib/carrierDetection.ts";

test("detects a generated Caribex manual label and preserves its printed tracking value", () => {
  assert.deepEqual(detectCarrier("12345-2026-Caribex"), {
    carrier: "caribex",
    trackingNumber: "12345-2026-CARIBEX",
    confidence: 100,
  });
});

test("validates generated Caribex manual-label tracking values", () => {
  assert.equal(validateTrackingNumber("caribex", "12345-2026-Caribex"), true);
  assert.equal(validateTrackingNumber("caribex", "1234-2026-Caribex"), false);
});
