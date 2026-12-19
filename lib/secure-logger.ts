export const SECURE_LOG_EVENTS = [
  "customer_setup_email_sent",
  "customer_setup_email_failed",
  "customer_signup_failed",
  "auth_request_completed",
  "auth_oauth_completed",
  "auth_session_loaded",
  "auth_session_saved",
  "auth_logout_completed",
] as const;

export type SecureLogEvent = (typeof SECURE_LOG_EVENTS)[number];

export const SECURE_LOG_REASONS = [
  "configuration_missing",
  "provider_failure",
  "invalid_provider_link",
  "database_failure",
  "unexpected_failure",
  "validation_failure",
] as const;

export type SecureLogReason = (typeof SECURE_LOG_REASONS)[number];

export type SecureLogMetadata = {
  status?: number;
  durationMs?: number;
  hasCode?: boolean;
  hasState?: boolean;
  hasSessionToken?: boolean;
  hasUser?: boolean;
  reason?: SecureLogReason;
};

export type SecureLogRecord = Readonly<Record<string, string | number | boolean>>;
export type SecureLogSink = (record: SecureLogRecord) => void;
export type SecureLogger = (
  event: SecureLogEvent,
  metadata?: SecureLogMetadata,
) => void;

type SafeMetadataKey =
  | "status"
  | "durationMs"
  | "hasCode"
  | "hasState"
  | "hasSessionToken"
  | "hasUser"
  | "reason";

type SafeValue = string | number | boolean;

const EVENT_SET: ReadonlySet<string> = new Set(SECURE_LOG_EVENTS);
const REASON_SET: ReadonlySet<string> = new Set(SECURE_LOG_REASONS);
const SAFE_METADATA_KEYS: readonly SafeMetadataKey[] = [
  "status",
  "durationMs",
  "hasCode",
  "hasState",
  "hasSessionToken",
  "hasUser",
  "reason",
];

function isSafeStatus(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 100 && value <= 599;
}

function isSafeDurationMs(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 300_000;
}

function isSafeReason(value: unknown): value is SecureLogReason {
  return typeof value === "string" && REASON_SET.has(value);
}

function isSafeValue(key: SafeMetadataKey, value: unknown): value is SafeValue {
  switch (key) {
    case "status":
      return isSafeStatus(value);
    case "durationMs":
      return isSafeDurationMs(value);
    case "hasCode":
    case "hasState":
    case "hasSessionToken":
    case "hasUser":
      return typeof value === "boolean";
    case "reason":
      return isSafeReason(value);
  }
}

/**
 * Read only own data properties from untrusted metadata. A proxy can throw from
 * ownKeys/getOwnPropertyDescriptor, so the whole metadata object is discarded on
 * any inspection failure. Accessor descriptors are intentionally ignored.
 */
function readSafeMetadata(metadata: unknown): Partial<Record<SafeMetadataKey, SafeValue>> {
  if ((typeof metadata !== "object" || metadata === null) && typeof metadata !== "function") {
    return {};
  }

  try {
    const descriptors = Object.getOwnPropertyDescriptors(metadata);
    const safeMetadata: Partial<Record<SafeMetadataKey, SafeValue>> = {};

    for (const key of SAFE_METADATA_KEYS) {
      const descriptor = descriptors[key];
      if (descriptor === undefined || !Object.prototype.hasOwnProperty.call(descriptor, "value")) {
        continue;
      }

      const value: unknown = descriptor.value;
      if (isSafeValue(key, value)) {
        safeMetadata[key] = value;
      }
    }

    return safeMetadata;
  } catch {
    return {};
  }
}

function defaultSink(record: SecureLogRecord): void {
  try {
    console.info(record);
  } catch {
    // Logging must never turn a diagnostic failure into an application failure.
  }
}

export function createSecureLogger(sink: SecureLogSink = defaultSink): SecureLogger {
  const emit: SecureLogSink = typeof sink === "function" ? sink : defaultSink;

  return (event: SecureLogEvent, metadata?: SecureLogMetadata): void => {
    if (typeof event !== "string" || !EVENT_SET.has(event)) {
      return;
    }

    const safeMetadata = readSafeMetadata(metadata);
    const record: Record<string, SafeValue> = { event };

    for (const key of SAFE_METADATA_KEYS) {
      const value = safeMetadata[key];
      if (value !== undefined) {
        record[key] = value;
      }
    }

    const immutableRecord = Object.freeze(record) as SecureLogRecord;
    try {
      emit(immutableRecord);
    } catch {
      // A sink is an integration boundary; never expose sink errors or let them escape.
    }
  };
}

export const secureLog = createSecureLogger();
export default secureLog;
