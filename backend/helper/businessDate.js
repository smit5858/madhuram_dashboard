/**
 * Dates for new Sales / Income entries: the calendar day (IST) the entry is made on.
 *
 * Computed in IST explicitly (India has no DST, so a fixed +05:30 offset is exact) rather than
 * the server's local timezone, so a server running in UTC still dates entries by the IST day.
 */
const BUSINESS_UTC_OFFSET_MINUTES = 330; // IST, +05:30

/**
 * SQL expression for the IST calendar date (DATE) of a UTC DATETIME column. `column` must be a
 * trusted, already-quoted identifier (never user input).
 *
 * Sequelize stores DATETIME in UTC (its default timezone "+00:00"; config/db.js doesn't change it).
 */
const businessDateSql = (column) => `DATE(DATE_ADD(${column}, INTERVAL ${BUSINESS_UTC_OFFSET_MINUTES} MINUTE))`;

/** Today's calendar date (YYYY-MM-DD) in IST, independent of the server's timezone. */
const getTodayIST = (now = new Date()) =>
  new Date(now.getTime() + BUSINESS_UTC_OFFSET_MINUTES * 60 * 1000).toISOString().slice(0, 10);

module.exports = { businessDateSql, getTodayIST };
