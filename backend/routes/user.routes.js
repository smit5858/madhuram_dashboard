const express = require("express");
const router = express.Router();
const authenticate = require("../middlewares/authenticate");
const emitOnSuccess = require("../middlewares/emitOnSuccess");
const authorize = require("../middlewares/authorize");
const userController = require("../controllers/user.controller");

// Realtime: emit these events after a write succeeds (see middlewares/emitOnSuccess.js).
const realtime = emitOnSuccess("user", ["users:changed"]);

router.get("/", authenticate, authorize("/users", "read"), userController.getUsers);
router.get("/roles", authenticate, authorize("/users", "read"), userController.getRoles);
router.get("/:id", authenticate, authorize("/users", "read"), userController.getUserById);
router.post("/", authenticate, authorize("/users", "create"), realtime("created"), userController.createUser);
router.put("/:id", authenticate, authorize("/users", "update"), realtime("updated"), userController.updateUser);
router.delete("/:id", authenticate, authorize("/users", "delete"), realtime("deleted"), userController.deleteUser);

module.exports = router;
