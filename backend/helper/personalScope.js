const { AccountEntry } = require("../models");

// Single home for the Account → Personal business/personal split.
//
// Sequelize reads are filtered by AccountEntry's defaultScope (isPersonal = false — see
// accountEntry.model.js). Raw SQL can't see model scopes, so it uses BUSINESS_ENTRY_SQL /
// PERSONAL_ENTRY_SQL below, written against the conventional `a` alias for account_entries.

const BUSINESS_ENTRY_SQL = "a.isPersonal = 0";
const PERSONAL_ENTRY_SQL = "a.isPersonal = 1";

const PERSONAL_LOCKED_MESSAGE = "This entry is in Personal. Move it back to Business before editing or deleting it.";
const LINKED_MESSAGE = "Linked entries can't be moved";

/**
 * Why `entry` can't be moved to Personal, or null when it can. Any entry can move, whatever its
 * status or source. Linked entries (Sale, Customer Ledger, Courier, Pending Bill) are still kept
 * in step by their source record: those lookups use AccountEntry.unscoped() (incomeSync /
 * pendingBill / order services), so an edit, cancel or delete there updates or removes the
 * entry even while it is in Personal.
 */
const moveBlockReason = (entry) => {
  if (!entry) return "Entry not found";
  if (entry.isPersonal) return "Already in Personal";
  return null;
};

/**
 * For business edit/delete/approve/reject endpoints: their lookups go through the defaultScope, so
 * a personal entry simply isn't found. Before answering 404, check whether the id is a personal
 * entry and answer 409 with a clear "move it back first" instead.
 * Returns true when it sent the 409 (caller must stop).
 */
const rejectIfPersonal = async (res, id, entryType) => {
  const personal = await AccountEntry.scope("personal").findOne({ where: { id, entryType }, attributes: ["id"] });
  if (!personal) return false;
  res.status(409).json({ success: false, message: PERSONAL_LOCKED_MESSAGE });
  return true;
};

module.exports = {
  BUSINESS_ENTRY_SQL,
  PERSONAL_ENTRY_SQL,
  LINKED_MESSAGE,
  PERSONAL_LOCKED_MESSAGE,
  moveBlockReason,
  rejectIfPersonal,
};
