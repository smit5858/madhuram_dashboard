// One-off helper: after running upa_import.sql, recomputes daily_account_balances for every
// date the import touched, so historical Income totals/running balance stay correct.
// Run from backend/: node scripts/recalcUpaImportDays.js
// Safe to delete after running once.
const path = require("path");
const fs = require("fs");
const { recalculateDay } = require("../services/dailyBalance.service");

const datesFile = process.argv[2] || path.join(__dirname, "upa_touched_dates.json");
const dates = JSON.parse(fs.readFileSync(datesFile, "utf-8")).sort();

(async () => {
  console.log(`Recalculating ${dates.length} dates, earliest first...`);
  for (const date of dates) {
    await recalculateDay(date);
    console.log(`  done: ${date}`);
  }
  console.log("All done.");
  process.exit(0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
