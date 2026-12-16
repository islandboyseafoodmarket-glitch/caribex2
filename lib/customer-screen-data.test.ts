import test from "node:test";
import assert from "node:assert/strict";
import { areAllCustomerScreenPackagesPickedUp, countEarlierUnloadedPackages, isCustomerScreenPackagePickedUp, isCustomerScreenPackageVisible, newlyAddedTvCustomerIds, sortCustomerScreenPackagesNewestFirst } from "./customer-screen-data.ts";

test("customer TV package rows sort newest-created shipments first", () => {
  const sorted = sortCustomerScreenPackagesNewestFirst([
    { id: "old", tracking: "OLD-1", stage: "ON_CONTAINER", created_at: "2026-01-10T12:00:00Z" },
    { id: "newest", tracking: "NEW-1", stage: "ROATAN_PICKUP", created_at: "2026-02-10T12:00:00Z" },
    { id: "middle", tracking: "MID-1", stage: "FLORIDA", created_at: "2026-02-02T12:00:00Z" },
    { id: "no-date", tracking: "NO-DATE", stage: "WAITING_CONTAINER", created_at: null },
  ]);

  assert.deepEqual(sorted.map((item) => item.id), ["newest", "middle", "old", "no-date"]);
});

test("picked-up detection is true only for the picked-up stage", () => {
  assert.equal(isCustomerScreenPackagePickedUp("PICKED_UP"), true);
  assert.equal(isCustomerScreenPackagePickedUp("ROATAN_PICKUP"), false);
  assert.equal(isCustomerScreenPackagePickedUp("ON_CONTAINER"), false);
  assert.equal(isCustomerScreenPackagePickedUp("OTHER"), false);
});

test("a TV customer is complete only when every eligible shipment is picked up", () => {
  assert.equal(areAllCustomerScreenPackagesPickedUp([]), false);
  assert.equal(areAllCustomerScreenPackagesPickedUp(["ON_CONTAINER"]), false);
  assert.equal(areAllCustomerScreenPackagesPickedUp(["PICKED_UP", "ROATAN_PICKUP"]), false);
  assert.equal(areAllCustomerScreenPackagesPickedUp(["PICKED_UP", "PICKED_UP"]), true);
});

test("only unloaded packages are visible on the customer TV screen", () => {
  assert.equal(isCustomerScreenPackageVisible("ON_CONTAINER"), false);
  assert.equal(isCustomerScreenPackageVisible("FLORIDA"), false);
  assert.equal(isCustomerScreenPackageVisible("OTHER"), false);
  assert.equal(isCustomerScreenPackageVisible("WAITING_CONTAINER"), false);
  assert.equal(isCustomerScreenPackageVisible("PICKED_UP"), false);
  assert.equal(isCustomerScreenPackageVisible("ROATAN_PICKUP"), true);
});

test("Earlier counts older-container packages still unloaded and unpicked", () => {
  const count = countEarlierUnloadedPackages([
    { stage: "ROATAN_PICKUP", container_ids: ["old-container"] },
    { stage: "ROATAN_PICKUP", container_ids: ["old-container"] },
    { stage: "PICKED_UP", container_ids: ["old-container"] },
    { stage: "ROATAN_PICKUP", container_ids: ["new-container"] },
    { stage: "ON_CONTAINER", container_ids: ["old-container"] },
    { stage: "ROATAN_PICKUP", container_ids: [] },
  ], [
    { id: "old-container", created_at: "2026-01-01T00:00:00Z" },
    { id: "new-container", created_at: "2026-02-01T00:00:00Z" },
  ]);

  assert.equal(count, 2);
  assert.equal(countEarlierUnloadedPackages(
    [{ stage: "ROATAN_PICKUP", container_ids: ["only-container"] }],
    [{ id: "only-container", created_at: "2026-02-01T00:00:00Z" }],
  ), 0);
});

test("TV arrival detection skips initial customers and catches later active or waiting additions", () => {
  assert.deepEqual(newlyAddedTvCustomerIds(null, ["a", "b"]), []);
  assert.deepEqual(newlyAddedTvCustomerIds(new Set(["a", "b"]), ["a", "b", "waiting-customer"]), ["waiting-customer"]);
});
