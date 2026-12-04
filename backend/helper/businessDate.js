/**
 * Business-day rules for dating new Sales / Income entries:
 *  - Anything entered at or after 18:00 (6 PM) counts toward the NEXT day.
 *  - The business is closed on Sunday, so a date that lands on Sunday rolls to Monday
 *    (e.g. Saturday after 6 PM → Monday).
 *
 * Computed in IST explicitly (India has no DST, so a fixed +05:30 offset is exact) rather than
 * the server's local timezone — a server running in UTC would otherwise treat 6 PM UTC
 * (11:30 PM IST) as the cutoff. Mirrors frontend/src/shared/utils/date.ts#getBusinessISODate.
 */
const BUSINESS_UTC_OFFSET_MINUTES = 330; // IST, +05:30
const BUSINESS_DAY_CUTOFF_HOUR = 18;

/** Returns the business date (YYYY-MM-DD) that an entry made at `now` belongs to. */
const getBusinessDate = (now = new Date()) => {
  // Shift into IST and read everything with UTC getters so the server's own TZ is irrelevant.
  const local = new Date(now.getTime() + BUSINESS_UTC_OFFSET_MINUTES * 60 * 1000);
  if (local.getUTCHours() >= BUSINESS_DAY_CUTOFF_HOUR) local.setUTCDate(local.getUTCDate() + 1);
  if (local.getUTCDay() === 0) local.setUTCDate(local.getUTCDate() + 1);
  return local.toISOString().slice(0, 10);
};

module.exports = { getBusinessDate, BUSINESS_DAY_CUTOFF_HOUR };
