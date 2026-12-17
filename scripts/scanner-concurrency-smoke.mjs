#!/usr/bin/env node

const required = [
  "SCANNER_TEST_BASE_URL",
  "SCANNER_TEST_TOKEN",
  "SCANNER_TEST_SESSION",
  "SCANNER_TEST_SHIPMENT_ID",
  "SCANNER_TEST_NEXT_KEY",
];
const missing = required.filter((name) => !process.env[name]);
if (missing.length) {
  console.error(`Missing required environment variables: ${missing.join(", ")}`);
  process.exit(2);
}

if (process.env.SCANNER_TEST_CONFIRM !== "UNLOAD_SAFE_TEST_SHIPMENT") {
  console.error("Refusing to run. Set SCANNER_TEST_CONFIRM=UNLOAD_SAFE_TEST_SHIPMENT only after selecting a safe test shipment.");
  process.exit(2);
}

const baseUrl = process.env.SCANNER_TEST_BASE_URL.replace(/\/$/, "");
const headers = {
  "Content-Type": "application/json",
  Authorization: `Bearer ${process.env.SCANNER_TEST_TOKEN}`,
  "x-scanner-session": process.env.SCANNER_TEST_SESSION,
};
const operation = (index) => ({
  operation_id: crypto.randomUUID(),
  shipment_id: process.env.SCANNER_TEST_SHIPMENT_ID,
  next_key: process.env.SCANNER_TEST_NEXT_KEY,
  test_worker: index + 1,
});

const startedAt = performance.now();
const responses = await Promise.all(Array.from({ length: 4 }, (_, index) => (async () => {
  const requestStartedAt = performance.now();
  const response = await fetch(`${baseUrl}/api/scanner-workflow`, {
    method: "POST",
    headers,
    body: JSON.stringify(operation(index)),
  });
  const body = await response.json().catch(() => ({}));
  return {
    worker: index + 1,
    status: response.status,
    code: body.code || null,
    elapsedMs: Math.round(performance.now() - requestStartedAt),
  };
})()));

const winners = responses.filter((result) => result.status >= 200 && result.status < 300);
const conflicts = responses.filter((result) => result.status === 409 && result.code === "CONCURRENT_WORKFLOW_UPDATE");
console.log(JSON.stringify({
  shipmentId: process.env.SCANNER_TEST_SHIPMENT_ID,
  nextKey: process.env.SCANNER_TEST_NEXT_KEY,
  totalElapsedMs: Math.round(performance.now() - startedAt),
  responses,
  summary: { successCount: winners.length, conflictCount: conflicts.length },
}, null, 2));

if (winners.length !== 1 || conflicts.length !== 3) {
  console.error("Unexpected result: expected exactly one successful transition and three controlled concurrency conflicts.");
  process.exit(1);
}
