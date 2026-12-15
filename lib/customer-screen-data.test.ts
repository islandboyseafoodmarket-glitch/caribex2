import test from "node:test";
import assert from "node:assert/strict";
import { isCustomerScreenPackagePickedUp, sortCustomerScreenPackagesNewestFirst } from "./customer-screen-data.ts";

test("customer TV package rows sort newest first across customers' complete package lists", () => {
  const sorted = sortCustomerScreenPackagesNewestFirst([
    { id: "old", tracking: "OLD-1", stage: "ON_CONTAINER", last_scan_at: "2026-01-10T12:00:00Z" },
    { id: "newest", tracking: "NEW-1", stage: "ROATAN_PICKUP", last_scan_at: "2026-02-10T12:00:00Z" },
    { id: "middle", tracking: "MID-1", stage: "FLORIDA", last_scan_at: "2026-02-02T12:00:00Z" },
    { id: "no-scan", tracking: "NO-SCAN", stage: "WAITING_CONTAINER", last_scan_at: null },
  ]);

  assert.deepEqual(sorted.map((item) => item.id), ["newest", "middle", "old", "no-scan"]);
});

test("picked-up detection is true only for the picked-up stage", () => {
  assert.equal(isCustomerScreenPackagePickedUp("PICKED_UP"), true);
  assert.equal(isCustomerScreenPackagePickedUp("ROATAN_PICKUP"), false);
  assert.equal(isCustomerScreenPackagePickedUp("ON_CONTAINER"), false);
  assert.equal(isCustomerScreenPackagePickedUp("OTHER"), false);
});
