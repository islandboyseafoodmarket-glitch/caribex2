import assert from "node:assert/strict";
import test from "node:test";
import { isScannerSessionExpired, SCANNER_SESSION_INACTIVITY_MS } from "./scanner-session.ts";

const NOW = Date.parse("2026-12-25T14:00:00.000Z");

void test("accepts a scanner session with recent activity", () => {
  assert.equal(isScannerSessionExpired(new Date(NOW - SCANNER_SESSION_INACTIVITY_MS + 1).toISOString(), NOW), false);
});

void test("expires a scanner session at three hours of inactivity", () => {
  assert.equal(isScannerSessionExpired(new Date(NOW - SCANNER_SESSION_INACTIVITY_MS).toISOString(), NOW), true);
});

void test("expires missing or malformed activity timestamps", () => {
  assert.equal(isScannerSessionExpired(null, NOW), true);
  assert.equal(isScannerSessionExpired("not-a-date", NOW), true);
});
