const { PersonalAuditLog } = require("../models");

// Single write path for the Personal audit trail (see personalAuditLog.model.js). Pass the
// transaction when the audited change has one, so the row commits (or rolls back) with it.
const clientIp = (req) => {
  const forwarded = req.headers["x-forwarded-for"];
  const ip = (forwarded ? String(forwarded).split(",")[0] : req.ip || req.socket?.remoteAddress || "").trim();
  return ip ? ip.slice(0, 64) : null;
};

const logPersonalAudit = (req, { action, entryId = null, entryType = null, detail = null, userId }, transaction) =>
  PersonalAuditLog.create(
    {
      action,
      userId: userId || req.user.id,
      entryId,
      entryType,
      detail: detail ? String(detail).slice(0, 255) : null,
      ipAddress: clientIp(req),
    },
    transaction ? { transaction } : undefined
  );

module.exports = { logPersonalAudit };
