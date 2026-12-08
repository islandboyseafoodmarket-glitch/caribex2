import assert from "node:assert/strict";
import test from "node:test";
import { buildConsolidationFeeSummary } from "./invoice-pricing.ts";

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
