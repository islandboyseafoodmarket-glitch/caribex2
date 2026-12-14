import test from "node:test";
import assert from "node:assert/strict";
import {
  decodeCrmHistoryCursor,
  encodeCrmHistoryCursor,
  parseCrmHistoryActor,
  parseCrmHistoryDate,
  parseCrmHistoryLimit,
  parseCrmHistoryType,
} from "./crm-history.ts";

const cursor = {
  created_at: "2026-12-14T21:00:00.123Z",
  sort_order: 2,
  id: "f04d0ea6-9c5c-44e6-bd1e-a427992c81dc",
};

test("history page size defaults to 50 and is bounded at 100", () => {
  assert.equal(parseCrmHistoryLimit(null), 50);
  assert.equal(parseCrmHistoryLimit("25"), 25);
  assert.equal(parseCrmHistoryLimit("500"), 100);
  assert.throws(() => parseCrmHistoryLimit("0"), /between 1 and 100/);
  assert.throws(() => parseCrmHistoryLimit("1.5"), /whole number/);
});

test("history date, type, and actor filters are validated and normalized", () => {
  assert.equal(parseCrmHistoryDate("2026-12-14", "from"), "2026-12-14");
  assert.equal(parseCrmHistoryDate(null, "from"), null);
  assert.throws(() => parseCrmHistoryDate("2026-02-30", "from"), /calendar date/);
  assert.equal(parseCrmHistoryType("all"), null);
  assert.equal(parseCrmHistoryType("followup"), "followup");
  assert.throws(() => parseCrmHistoryType("event"), /must be/);
  assert.equal(parseCrmHistoryActor("f04d0ea6-9c5c-44e6-bd1e-a427992c81dc"), "f04d0ea6-9c5c-44e6-bd1e-a427992c81dc");
  assert.throws(() => parseCrmHistoryActor("not-an-id"), /valid identifier/);
});

test("opaque history cursors round-trip a stable timestamp/type/id tuple", () => {
  const encoded = encodeCrmHistoryCursor(cursor);
  assert.ok(encoded);
  assert.deepEqual(decodeCrmHistoryCursor(encoded), cursor);
  assert.equal(decodeCrmHistoryCursor(null), null);
  assert.throws(() => decodeCrmHistoryCursor("not a cursor"), /cursor is invalid/);
});
