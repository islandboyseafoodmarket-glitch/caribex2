import assert from "node:assert/strict";
import test from "node:test";
import {
  caribexManualLabelOwnerMatches,
  caribexManualLabelOwnerMismatchMessage,
  describeCaribexManualLabelOwner,
} from "./caribex-manual-label-owner.ts";

test("matches an account-specific label to the customer's account and port", () => {
  assert.equal(
    caribexManualLabelOwnerMatches(
      { account_number: "305", destination_port: "utila" },
      { numero_cliente: 305, puerto: "Utila" },
    ),
    true,
  );
});

test("allows zero-padded label account numbers to match the same account", () => {
  assert.equal(
    caribexManualLabelOwnerMatches(
      { account_number: "00305", destination_port: "UTILA" },
      { numero_cliente: 305, puerto: "utila" },
    ),
    true,
  );
});

test("rejects a label when the selected customer account is different", () => {
  assert.equal(
    caribexManualLabelOwnerMatches(
      { account_number: "305", destination_port: "utila" },
      { numero_cliente: 412, puerto: "utila" },
    ),
    false,
  );
});

test("rejects a label when the account matches but the port is different", () => {
  assert.equal(
    caribexManualLabelOwnerMatches(
      { account_number: "305", destination_port: "utila" },
      { numero_cliente: 305, puerto: "guanaja" },
    ),
    false,
  );
});

test("rejects a restricted label if no customer is selected", () => {
  assert.equal(caribexManualLabelOwnerMatches({ account_number: "305", destination_port: "utila" }, null), false);
});

test("keeps generic labels unrestricted when they have no owner metadata", () => {
  assert.equal(caribexManualLabelOwnerMatches({ account_number: null, destination_port: null }, null), true);
});

test("formats the mismatch error with the printed port-prefix account", () => {
  const label = { account_number: "305", destination_port: "utila" };
  assert.equal(describeCaribexManualLabelOwner(label), "Utila account U-305");
  assert.equal(
    caribexManualLabelOwnerMismatchMessage(label),
    "This Caribex label is assigned to Utila account U-305. Select that customer before receiving the shipment.",
  );
});
