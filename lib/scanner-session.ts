export const SCANNER_SESSION_INACTIVITY_MS = 3 * 60 * 60 * 1000;

export function isScannerSessionExpired(lastSeenAt: string | null | undefined, now = Date.now()): boolean {
  if (!lastSeenAt) return true;
  const timestamp = Date.parse(lastSeenAt);
  return !Number.isFinite(timestamp) || now - timestamp >= SCANNER_SESSION_INACTIVITY_MS;
}

export const SCANNER_SESSION_EXPIRED_MESSAGE = "Scanner session expired after three hours of inactivity. Please sign in again.";
