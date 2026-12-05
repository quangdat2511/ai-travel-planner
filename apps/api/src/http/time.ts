const CITY_OFFSET_MS = 7 * 3_600_000;

/**
 * An instant in city time, Asia/Ho_Chi_Minh, which is UTC+7 all year: `2026-12-12T14:00:00+07:00`.
 * The fraction of a second is dropped (docs/contract/auth.md, section 1).
 */
export function cityInstant(date: Date): string {
  return `${new Date(date.getTime() + CITY_OFFSET_MS).toISOString().slice(0, 19)}+07:00`;
}
