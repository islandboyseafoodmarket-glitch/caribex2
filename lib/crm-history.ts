export const CRM_HISTORY_DEFAULT_LIMIT = 50;
export const CRM_HISTORY_MAX_LIMIT = 100;

export type CrmHistoryCursor = {
  created_at: string;
  sort_order: number;
  id: string;
};

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const ISO_TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/;

export function parseCrmHistoryLimit(value: string | null): number {
  if (value === null || value.trim() === "") return CRM_HISTORY_DEFAULT_LIMIT;
  if (!/^\d+$/.test(value.trim())) throw new Error("limit must be a whole number");
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1) throw new Error("limit must be between 1 and 100");
  return Math.min(parsed, CRM_HISTORY_MAX_LIMIT);
}

export function parseCrmHistoryDate(value: string | null, name: string): string | null {
  if (value === null || value.trim() === "") return null;
  const date = value.trim();
  if (!DATE_ONLY_PATTERN.test(date)) throw new Error(`${name} must be a valid calendar date`);
  const parsed = new Date(`${date}T00:00:00.000Z`);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) {
    throw new Error(`${name} must be a valid calendar date`);
  }
  return date;
}

export function parseCrmHistoryType(value: string | null): "note" | "followup" | "contact" | null {
  if (value === null || value.trim() === "" || value === "all") return null;
  if (value === "note" || value === "followup" || value === "contact") return value;
  throw new Error("type must be note, followup, contact, or all");
}

export function parseCrmHistoryActor(value: string | null): string | null {
  if (value === null || value.trim() === "") return null;
  const id = value.trim();
  if (!UUID_PATTERN.test(id)) throw new Error("actor_id must be a valid identifier");
  return id;
}

export function decodeCrmHistoryCursor(value: string | null): CrmHistoryCursor | null {
  if (value === null || value.trim() === "") return null;
  if (!/^[A-Za-z0-9_-]{1,1024}$/.test(value)) throw new Error("cursor is invalid");
  try {
    const decoded = Buffer.from(value, "base64url").toString("utf8");
    const parsed = JSON.parse(decoded) as Partial<CrmHistoryCursor>;
    if (typeof parsed.created_at !== "string" || !ISO_TIMESTAMP_PATTERN.test(parsed.created_at)) throw new Error("bad timestamp");
    if (!Number.isInteger(parsed.sort_order) || ![1, 2, 3].includes(parsed.sort_order as number)) throw new Error("bad sort order");
    if (typeof parsed.id !== "string" || !UUID_PATTERN.test(parsed.id)) throw new Error("bad id");
    if (!Number.isFinite(Date.parse(parsed.created_at))) throw new Error("bad timestamp");
    return { created_at: parsed.created_at, sort_order: parsed.sort_order as number, id: parsed.id };
  } catch {
    throw new Error("cursor is invalid");
  }
}

export function encodeCrmHistoryCursor(cursor: CrmHistoryCursor | null | undefined): string | null {
  if (!cursor) return null;
  return Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url");
}
