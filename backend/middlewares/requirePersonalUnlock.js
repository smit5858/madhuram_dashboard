const { verifyPersonalUnlockToken } = require("../helper/token");
const { User } = require("../models");

// Guards every /personal endpoint that shows or changes personal data (list, view, summary,
// export, move back). Runs AFTER authenticate: the request needs both the normal login token and
// a valid Personal unlock token in the X-Personal-Token header, issued to THIS user and carrying
// their current personalTokenVersion (bumped on Lock, logout and password change/reset, which
// revokes every earlier token). 423 Locked tells the client to show the lock screen.
module.exports = async (req, res, next) => {
  const token = req.headers["x-personal-token"];
  if (!token) return res.status(423).json({ success: false, code: "PERSONAL_LOCKED", message: "Personal is locked" });

  try {
    const payload = verifyPersonalUnlockToken(String(token));
    if (Number(payload.sub) !== Number(req.user.id)) throw new Error("Token belongs to another user");

    const user = await User.findByPk(req.user.id, { attributes: ["id", "personalTokenVersion", "personalPasswordHash"] });
    if (!user || !user.personalPasswordHash || user.personalTokenVersion !== payload.v) throw new Error("Token revoked");

    req.personalUnlock = { expiresAt: payload.exp * 1000 };
    return next();
  } catch (err) {
    return res.status(423).json({ success: false, code: "PERSONAL_LOCKED", message: "Personal is locked — enter your Personal password" });
  }
};
