import test from "node:test";
import assert from "node:assert/strict";
import { normalizeWorkflowKey } from "./scanner-workflow-stage.ts";

test("normalizes ferry unload labels to the canonical UNLOADED key", () => {
  assert.equal(normalizeWorkflowKey("UNLOADED"), "UNLOADED");
  assert.equal(normalizeWorkflowKey("Descargado"), "UNLOADED");
  assert.equal(normalizeWorkflowKey("Descargado Roatán"), "UNLOADED");
  assert.equal(normalizeWorkflowKey("Ready for Pickup"), "UNLOADED");
});

test("normalizes other mobile workflow labels without permitting arbitrary transitions", () => {
  assert.equal(normalizeWorkflowKey("En tránsito"), "IN_TRANSIT");
  assert.equal(normalizeWorkflowKey("Check-in"), "CHECK_IN");
  assert.equal(normalizeWorkflowKey("Picked Up"), "PICKED_UP");
  assert.equal(normalizeWorkflowKey("unexpected-stage"), "UNEXPECTED-STAGE");
});
