/**
 * Business-day rules for dating new Sales / Income entries:
 *  - An entry counts toward the calendar day (IST) it is made on.
 *  - The business is closed on Sunday, so a date that lands on Sunday rolls to Monday.
 *
 * Computed in IST explicitly (India has no DST, so a fixed +05:30 offset is exact) rather than
 * the server's local timezone, so a server running in UTC still dates entries by the IST day.
 * Mirrors frontend/src/shared/utils/date.ts#getBusinessISODate.
 */
const BUSINESS_UTC_OFFSET_MINUTES = 330; // IST, +05:30

/** Returns the business date (YYYY-MM-DD) that an entry made at `now` belongs to. */
const getBusinessDate = (now = new Date()) => {
  // Shift into IST and read everything with UTC getters so the server's own TZ is irrelevant.
  const local = new Date(now.getTime() + BUSINESS_UTC_OFFSET_MINUTES * 60 * 1000);
  if (local.getUTCDay() === 0) local.setUTCDate(local.getUTCDate() + 1);
  return local.toISOString().slice(0, 10);
};

/**
 * SQL twin of getBusinessDate: returns a MySQL expression that evaluates to the business date
 * (DATE) of a UTC DATETIME column. Built from the same offset constant above so the JS and SQL
 * rules can't drift apart. `column` must be a trusted, already-quoted identifier (never user
 * input).
 *
 *  - Shifting by the IST offset gives the IST calendar date.
 *  - DAYOFWEEK() = 1 is Sunday, which rolls on to Monday.
 *
 * Sequelize stores DATETIME in UTC (its default timezone "+00:00"; config/db.js doesn't change it).
 */
const businessDateSql = (column) => {
  const base = `DATE(DATE_ADD(${column}, INTERVAL ${BUSINESS_UTC_OFFSET_MINUTES} MINUTE))`;
  return `DATE_ADD(${base}, INTERVAL IF(DAYOFWEEK(${base}) = 1, 1, 0) DAY)`;
};

/** Today's calendar date (YYYY-MM-DD) in IST, independent of the server's timezone. */
const getTodayIST = (now = new Date()) =>
  new Date(now.getTime() + BUSINESS_UTC_OFFSET_MINUTES * 60 * 1000).toISOString().slice(0, 10);

module.exports = { getBusinessDate, businessDateSql, getTodayIST };
