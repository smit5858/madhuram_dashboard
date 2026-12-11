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

/**
 * SQL twin of getBusinessDate: returns a MySQL expression that evaluates to the business date
 * (DATE) of a UTC DATETIME column. Built from the same two constants above so the JS and SQL
 * rules can't drift apart. `column` must be a trusted, already-quoted identifier (never user
 * input).
 *
 *  - Shifting by (offset + (24 - cutoff) hours) moves "at or after 18:00 IST" onto the next calendar day.
 *  - DAYOFWEEK() = 1 is Sunday, which rolls on to Monday.
 *
 * Sequelize stores DATETIME in UTC (its default timezone "+00:00"; config/db.js doesn't change it).
 */
const businessDateSql = (column) => {
  const shiftMinutes = BUSINESS_UTC_OFFSET_MINUTES + (24 - BUSINESS_DAY_CUTOFF_HOUR) * 60;
  const base = `DATE(DATE_ADD(${column}, INTERVAL ${shiftMinutes} MINUTE))`;
  return `DATE_ADD(${base}, INTERVAL IF(DAYOFWEEK(${base}) = 1, 1, 0) DAY)`;
};

/** Today's calendar date (YYYY-MM-DD) in IST, independent of the server's timezone. */
const getTodayIST = (now = new Date()) =>
  new Date(now.getTime() + BUSINESS_UTC_OFFSET_MINUTES * 60 * 1000).toISOString().slice(0, 10);

module.exports = { getBusinessDate, businessDateSql, getTodayIST, BUSINESS_DAY_CUTOFF_HOUR };
