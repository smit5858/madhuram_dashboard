const jwt = require("jsonwebtoken");

exports.generateAccessToken = (payload) => {
  return jwt.sign(payload, process.env.JWT_SECRET, {
    expiresIn: process.env.ACCESS_TOKEN_EXPIRY || "24h",
  });
};

exports.verifyAccessToken = (token) => {
  return jwt.verify(token, process.env.JWT_SECRET);
};

exports.generateRefreshToken = (payload) => {
  const secret = process.env.REFRESH_TOKEN_SECRET || (process.env.JWT_SECRET ? process.env.JWT_SECRET + "_refresh" : "default_refresh_secret");
  return jwt.sign(payload, secret, {
    expiresIn: process.env.REFRESH_TOKEN_EXPIRY || "7d",
  });
};

// Public download links for After Service files (sent to customers on WhatsApp). Signed with their
// own secret so a share token can never pass as a login token, and vice versa.
const fileShareSecret = () => process.env.FILE_SHARE_SECRET || `${process.env.JWT_SECRET}_file_share`;

exports.generateFileShareToken = (payload, expiresIn) => jwt.sign({ ...payload, purpose: "file_share" }, fileShareSecret(), { expiresIn });

exports.verifyFileShareToken = (token) => {
  const payload = jwt.verify(token, fileShareSecret());
  if (payload.purpose !== "file_share") throw new Error("Invalid share token");
  return payload;
};

exports.verifyRefreshToken = (token) => {
  const secret = process.env.REFRESH_TOKEN_SECRET || (process.env.JWT_SECRET ? process.env.JWT_SECRET + "_refresh" : "default_refresh_secret");
  return jwt.verify(token, secret);
};

