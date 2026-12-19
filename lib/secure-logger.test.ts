import assert from "node:assert/strict";
import test from "node:test";
import {
  createSecureLogger,
  SECURE_LOG_EVENTS,
  type SecureLogRecord,
} from "./secure-logger.ts";

test("emits only the fixed event and safe diagnostic fields", () => {
  const records: SecureLogRecord[] = [];
  const logger = createSecureLogger((record) => records.push(record));
  const metadata = {
    status: 201,
    durationMs: 42,
    hasCode: true,
    hasState: false,
    hasSessionToken: true,
    hasUser: false,
    reason: "provider_failure" as const,
    token: "full-secret-token",
    cookie: "session=full-secret-cookie",
    password: "full-password",
    url: "https://example.test/callback?code=full-secret-code",
    error: new Error("password=full-secret-password"),
    nested: { accessToken: "nested-secret" },
  };

  logger("auth_oauth_completed", metadata);

  assert.deepEqual(records, [
    {
      event: "auth_oauth_completed",
      status: 201,
      durationMs: 42,
      hasCode: true,
      hasState: false,
      hasSessionToken: true,
      hasUser: false,
      reason: "provider_failure",
    },
  ]);
  assert.equal(Object.isFrozen(records[0]), true);
  assert.deepEqual(metadata, {
    status: 201,
    durationMs: 42,
    hasCode: true,
    hasState: false,
    hasSessionToken: true,
    hasUser: false,
    reason: "provider_failure",
    token: "full-secret-token",
    cookie: "session=full-secret-cookie",
    password: "full-password",
    url: "https://example.test/callback?code=full-secret-code",
    error: new Error("password=full-secret-password"),
    nested: { accessToken: "nested-secret" },
  });
});

test("accepts every fixed event and emits no caller-supplied event text", () => {
  const records: SecureLogRecord[] = [];
  const logger = createSecureLogger((record) => records.push(record));

  for (const event of SECURE_LOG_EVENTS) {
    logger(event);
  }

  assert.deepEqual(
    records.map((record) => record.event),
    [...SECURE_LOG_EVENTS],
  );
});

test("drops forged events", () => {
  const records: SecureLogRecord[] = [];
  const logger = createSecureLogger((record) => records.push(record));

  logger("auth_request_completed/https://attacker.test" as never);
  logger("customer_signup_completed" as never);
  logger({ toString: () => "auth_request_completed" } as never);

  assert.deepEqual(records, []);
});

test("keeps valid metric bounds and drops invalid numbers", () => {
  const records: SecureLogRecord[] = [];
  const logger = createSecureLogger((record) => records.push(record));

  logger("customer_signup_failed", {
    status: 100,
    durationMs: 0,
  });
  logger("customer_signup_failed", {
    status: 599,
    durationMs: 300_000,
  });
  logger("customer_signup_failed", {
    status: 99,
    durationMs: 301_000,
  });
  logger("customer_signup_failed", {
    status: 600,
    durationMs: -1,
  });
  logger("customer_signup_failed", {
    status: Number.NaN,
    durationMs: Number.POSITIVE_INFINITY,
  });
  logger("customer_signup_failed", {
    status: 200.5,
    durationMs: 1.5,
  });

  assert.deepEqual(records, [
    { event: "customer_signup_failed", status: 100, durationMs: 0 },
    { event: "customer_signup_failed", status: 599, durationMs: 300_000 },
    { event: "customer_signup_failed" },
    { event: "customer_signup_failed" },
    { event: "customer_signup_failed" },
    { event: "customer_signup_failed" },
  ]);
});

test("accepts only enumerated reasons and never string credentials", () => {
  const records: SecureLogRecord[] = [];
  const logger = createSecureLogger((record) => records.push(record));

  logger("customer_signup_failed", { reason: "database_failure" });
  logger("customer_signup_failed", { reason: "password=secret" as never });
  logger("customer_signup_failed", { reason: "https://attacker.test" as never });
  logger("customer_signup_failed", { reason: "access-token-value" as never });

  assert.deepEqual(records, [
    { event: "customer_signup_failed", reason: "database_failure" },
    { event: "customer_signup_failed" },
    { event: "customer_signup_failed" },
    { event: "customer_signup_failed" },
  ]);
});

test("ignores inherited fields and does not invoke getters", () => {
  let getterCalls = 0;
  const prototype = { status: 503, reason: "database_failure" };
  const metadata = Object.create(prototype) as Record<string, unknown>;
  Object.defineProperty(metadata, "durationMs", {
    enumerable: true,
    get() {
      getterCalls += 1;
      return 123;
    },
  });
  Object.defineProperty(metadata, "hasUser", {
    enumerable: true,
    value: true,
  });

  const records: SecureLogRecord[] = [];
  createSecureLogger((record) => records.push(record))(
    "auth_session_loaded",
    metadata as never,
  );

  assert.equal(getterCalls, 0);
  assert.deepEqual(records, [{ event: "auth_session_loaded", hasUser: true }]);
});

test("fails closed for a metadata proxy that throws during inspection", () => {
  const records: SecureLogRecord[] = [];
  const logger = createSecureLogger((record) => records.push(record));
  const metadata = new Proxy(
    {},
    {
      ownKeys() {
        throw new Error("do not expose proxy error");
      },
    },
  );

  assert.doesNotThrow(() => logger("auth_request_completed", metadata as never));
  assert.deepEqual(records, [{ event: "auth_request_completed" }]);
});

test("does not invoke a throwing property getter even when other fields are valid", () => {
  const metadata: Record<string, unknown> = { status: 204 };
  Object.defineProperty(metadata, "reason", {
    enumerable: true,
    get() {
      throw new Error("secret getter error");
    },
  });

  const records: SecureLogRecord[] = [];
  assert.doesNotThrow(() =>
    createSecureLogger((record) => records.push(record))(
      "auth_request_completed",
      metadata as never,
    ),
  );
  assert.deepEqual(records, [{ event: "auth_request_completed", status: 204 }]);
});

test("swallows sink exceptions without exposing the thrown value", () => {
  const secretError = new Error("password=secret-token");
  const logger = createSecureLogger(() => {
    throw secretError;
  });

  assert.doesNotThrow(() =>
    logger("customer_setup_email_failed", {
      reason: "provider_failure",
    }),
  );
});

test("uses console.info as the default sink with a sanitized frozen record", () => {
  let seen: unknown;
  const originalInfo = console.info;
  console.info = (record: unknown): void => {
    seen = record;
  };

  try {
    createSecureLogger()("auth_logout_completed", {
      hasSessionToken: true,
      password: "should-not-log",
    } as never);
  } finally {
    console.info = originalInfo;
  }

  assert.deepEqual(seen, {
    event: "auth_logout_completed",
    hasSessionToken: true,
  });
  assert.equal(Object.isFrozen(seen), true);
});
