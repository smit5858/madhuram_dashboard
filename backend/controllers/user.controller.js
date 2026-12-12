const { User, Role } = require("../models");
const { forceLogout } = require("../socket");
const { Op } = require("sequelize");
const { hashPassword } = require("../helper/common");

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_REGEX = /^\d{10}$/;
// Optional field: blank/null clears it, anything else must be exactly 10 digits (spaces are
// stripped so a formatted "98765 43210" from the UI is accepted). Returns undefined when invalid.
const normalizeOptionalPhone = (phone) => {
  if (phone === null || phone === undefined) return null;
  const digits = String(phone).replace(/\s+/g, "");
  if (!digits) return null;
  return PHONE_REGEX.test(digits) ? digits : undefined;
};
const SAFE_ATTRIBUTES = {
  exclude: [
    "password",
    "refreshToken",
    "tokenInvalidatedAt",
    "personalPasswordHash",
    "personalFailedAttempts",
    "personalLockedUntil",
    "personalTokenVersion",
  ],
};

// GET /users
exports.getUsers = async (req, res) => {
  try {
    const { search, name, email, role, status, page, limit } = req.query;

    // Deleted users never show in the table — separate from isActive/"Inactive" filtering below.
    const where = { deletedAt: null };
    const roleWhere = {};

    if (name) {
      where.name = { [Op.like]: `%${name.trim()}%` };
    }
    if (email) {
      where.email = { [Op.like]: `%${email.trim()}%` };
    }

    if (search && search.trim()) {
      const s = `%${search.trim()}%`;
      where[Op.or] = [{ name: { [Op.like]: s } }, { email: { [Op.like]: s } }, { phone: { [Op.like]: s } }];
    }

    if (role) {
      const roleId = parseInt(role, 10);
      if (!Number.isNaN(roleId) && String(roleId) === String(role).trim()) {
        where.roleId = roleId;
      } else {
        roleWhere.name = role;
      }
    }

    if (status === "active") {
      where.isActive = true;
    } else if (status === "inactive") {
      where.isActive = false;
    }

    // Pagination — always coerce to safe, bounded integers
    const pageNum = Math.max(parseInt(page, 10) || 1, 1);
    const limitNum = Math.min(Math.max(parseInt(limit, 10) || 10, 1), 100);
    const offset = (pageNum - 1) * limitNum;

    const { count, rows } = await User.findAndCountAll({
      where,
      attributes: SAFE_ATTRIBUTES,
      include: [
        {
          model: Role,
          attributes: ["id", "name"],
          where: Object.keys(roleWhere).length ? roleWhere : undefined,
        },
      ],
      order: [["createdAt", "DESC"]],
      limit: limitNum,
      offset,
      distinct: true,
    });

    return res.status(200).json({
      success: true,
      data: rows,
      meta: {
        page: pageNum,
        limit: limitNum,
        total: count,
        totalPages: Math.ceil(count / limitNum) || 1,
      },
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// GET /users/roles
// Lightweight lookup used to populate role dropdowns (filters + create/edit form)
exports.getRoles = async (req, res) => {
  try {
    const roles = await Role.findAll({ attributes: ["id", "name", "isActive"], order: [["id", "ASC"]] });
    return res.status(200).json({ success: true, data: roles });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// GET /users/:id
exports.getUserById = async (req, res) => {
  try {
    const { id } = req.params;

    const user = await User.findByPk(id, {
      attributes: SAFE_ATTRIBUTES,
      include: [{ model: Role, attributes: ["id", "name"] }],
    });

    if (!user) {
      return res.status(404).json({ success: false, message: "User not found" });
    }

    return res.status(200).json({ success: true, data: user });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// POST /users
exports.createUser = async (req, res) => {
  try {
    const { name, email, password, roleId, allowedCity, isActive, phone } = req.body || {};

    const normalizedPhone = normalizeOptionalPhone(phone);
    if (normalizedPhone === undefined) {
      return res.status(400).json({ success: false, message: "Phone number must be exactly 10 digits" });
    }

    if (!name || !name.trim()) {
      return res.status(400).json({ success: false, message: "Name is required" });
    }
    if (!email || !email.trim() || !EMAIL_REGEX.test(email.trim())) {
      return res.status(400).json({ success: false, message: "A valid email is required" });
    }
    if (!password || password.length < 6) {
      return res.status(400).json({ success: false, message: "Password must be at least 6 characters" });
    }
    if (!roleId) {
      return res.status(400).json({ success: false, message: "Role is required" });
    }

    const role = await Role.findByPk(roleId);
    if (!role) {
      return res.status(400).json({ success: false, message: "Selected role does not exist" });
    }
    if (!role.isActive) {
      return res.status(400).json({ success: false, message: "Selected role is inactive and cannot be assigned" });
    }

    const trimmedEmail = email.trim().toLowerCase();
    const existing = await User.findOne({ where: { email: trimmedEmail } });
    if (existing) {
      return res.status(409).json({
        success: false,
        message: `A user already exists with email ${trimmedEmail}`,
      });
    }

    const user = await User.create({
      name: name.trim(),
      email: trimmedEmail,
      password: hashPassword(password),
      roleId,
      allowedCity: allowedCity ? allowedCity.trim() : null,
      phone: normalizedPhone,
      isActive: isActive !== undefined ? Boolean(isActive) : true,
    });

    const sanitized = user.toJSON();
    delete sanitized.password;
    delete sanitized.refreshToken;
    delete sanitized.tokenInvalidatedAt;

    return res.status(201).json({
      success: true,
      message: "User created successfully",
      data: { ...sanitized, Role: { id: role.id, name: role.name } },
    });
  } catch (err) {
    if (err.name === "SequelizeUniqueConstraintError") {
      return res.status(409).json({ success: false, message: "A user with this email already exists" });
    }
    if (err.name === "SequelizeValidationError") {
      return res.status(400).json({ success: false, message: err.errors?.[0]?.message || "Invalid user data" });
    }
    return res.status(500).json({ success: false, message: err.message });
  }
};

// PUT /users/:id
exports.updateUser = async (req, res) => {
  try {
    const { id } = req.params;
    const { name, email, password, roleId, allowedCity, isActive, phone } = req.body || {};

    const user = await User.findByPk(id);
    if (!user) {
      return res.status(404).json({ success: false, message: "User not found" });
    }
    const wasActive = user.isActive;
    const previousRoleId = user.roleId;

    if (email !== undefined) {
      const trimmedEmail = String(email).trim().toLowerCase();
      if (!EMAIL_REGEX.test(trimmedEmail)) {
        return res.status(400).json({ success: false, message: "A valid email is required" });
      }
      if (trimmedEmail !== user.email) {
        const existing = await User.findOne({
          where: { email: trimmedEmail, id: { [Op.ne]: id } },
        });
        if (existing) {
          return res.status(409).json({
            success: false,
            message: `Another user already exists with email ${trimmedEmail}`,
          });
        }
      }
      user.email = trimmedEmail;
    }

    if (roleId !== undefined) {
      const role = await Role.findByPk(roleId);
      if (!role) {
        return res.status(400).json({ success: false, message: "Selected role does not exist" });
      }
      if (!role.isActive) {
        return res.status(400).json({ success: false, message: "Selected role is inactive and cannot be assigned" });
      }
      user.roleId = roleId;
    }

    if (name !== undefined) {
      if (!name.trim()) {
        return res.status(400).json({ success: false, message: "Name cannot be empty" });
      }
      user.name = name.trim();
    }

    if (phone !== undefined) {
      const normalizedPhone = normalizeOptionalPhone(phone);
      if (normalizedPhone === undefined) {
        return res.status(400).json({ success: false, message: "Phone number must be exactly 10 digits" });
      }
      user.phone = normalizedPhone;
    }

    if (allowedCity !== undefined) user.allowedCity = allowedCity ? allowedCity.trim() : null;
    if (isActive !== undefined) user.isActive = Boolean(isActive);

    if (password) {
      if (password.length < 6) {
        return res.status(400).json({ success: false, message: "Password must be at least 6 characters" });
      }
      user.password = hashPassword(password);
      // Changing the password invalidates existing sessions for this user
      user.tokenInvalidatedAt = new Date();
      user.refreshToken = null;
    }

    // Deactivating a user or changing their role ends every open session: the JWT carries the
    // role (Admin bypass included), so an old token must not keep the old access.
    const deactivated = wasActive && !user.isActive;
    const roleChanged = roleId !== undefined && Number(previousRoleId) !== Number(user.roleId);
    if (deactivated || roleChanged) {
      user.tokenInvalidatedAt = new Date();
      user.refreshToken = null;
    }

    await user.save();
    if (deactivated || roleChanged || password) {
      forceLogout(user.id, deactivated ? "deactivated" : roleChanged ? "role_changed" : "password_changed");
    }

    const refreshed = await User.findByPk(id, {
      attributes: SAFE_ATTRIBUTES,
      include: [{ model: Role, attributes: ["id", "name"] }],
    });

    return res.status(200).json({
      success: true,
      message: "User updated successfully",
      data: refreshed,
    });
  } catch (err) {
    if (err.name === "SequelizeUniqueConstraintError") {
      return res.status(409).json({ success: false, message: "Email already in use" });
    }
    if (err.name === "SequelizeValidationError") {
      return res.status(400).json({ success: false, message: err.errors?.[0]?.message || "Invalid user data" });
    }
    return res.status(500).json({ success: false, message: err.message });
  }
};

// DELETE /users/:id
exports.deleteUser = async (req, res) => {
  try {
    const { id } = req.params;
    const requester = req.user;

    if (requester && parseInt(id, 10) === requester.id) {
      return res.status(400).json({ success: false, message: "You cannot delete your own account" });
    }

    const user = await User.findOne({ where: { id, deletedAt: null } });
    if (!user) {
      return res.status(404).json({ success: false, message: "User not found" });
    }

    // Delete: removes the user from the table/login, but keeps the row (not a DB hard-delete)
    // so sells/stock-movement/courier records they created keep showing their name — see
    // deletedAt comment in user.model.js. Distinct from Deactivate (isActive), which keeps the
    // user visible in the table as "Inactive" and reversible.
    user.deletedAt = new Date();
    user.isActive = false;
    user.tokenInvalidatedAt = new Date();
    user.refreshToken = null;
    await user.save();
    forceLogout(user.id, "deleted");

    return res.status(200).json({
      success: true,
      message: "User deleted successfully",
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};
