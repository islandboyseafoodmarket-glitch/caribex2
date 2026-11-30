import assert from "node:assert/strict";
import test from "node:test";
import {
  CUSTOMER_ACCOUNT_TYPES,
  isAllowedCustomerAccountType,
} from "./customer-account-type.ts";

test("public signup renders exactly Personal, Business, and Prepaid choices", () => {
  assert.deepEqual(
    CUSTOMER_ACCOUNT_TYPES.map((type) => type.value),
    ["Personal", "Negocio", "Developer / Builder — Prepaid"],
  );
  assert.deepEqual(
    CUSTOMER_ACCOUNT_TYPES.map((type) => [type.labelEn, type.labelEs]),
    [
      ["Personal", "Personal"],
      ["Business", "Negocio"],
      ["Prepaid", "Prepago"],
    ],
  );
});

test("customer accounts API allowlist accepts all three public account types", () => {
  assert.equal(isAllowedCustomerAccountType("Personal"), true);
  assert.equal(isAllowedCustomerAccountType("Negocio"), true);
  assert.equal(isAllowedCustomerAccountType("Developer / Builder — Prepaid"), true);
  assert.equal(isAllowedCustomerAccountType("Business"), true);
  assert.equal(isAllowedCustomerAccountType("Prepaid"), true);
});

test("customer accounts API rejects blank and unsupported account types", () => {
  assert.equal(isAllowedCustomerAccountType(""), false);
  assert.equal(isAllowedCustomerAccountType("Individual"), false);
  assert.equal(isAllowedCustomerAccountType("Admin"), false);
  assert.equal(isAllowedCustomerAccountType("Business"), true);
});
