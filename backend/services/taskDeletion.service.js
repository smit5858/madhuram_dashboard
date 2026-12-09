const { Op } = require("sequelize");
const { Task, TaskAssignee, TaskStatusHistory, TaskNote, ProjectMember, ActivityLog, Notification } = require("../models");

// Hard-deletes tasks together with everything that hangs off them — assignees, status history,
// notes, their activity-log entries, and the "task" notifications pointing at them — inside the
// caller's transaction. Used by DELETE /tasks/:id and DELETE /projects/:id (which removes the
// project's tasks first). Callers must enforce Admin-only access; this only does the deletion.
const deleteTasksCascade = async (taskIds, transaction) => {
  if (!taskIds.length) return;
  const byTask = { taskId: { [Op.in]: taskIds } };
  await TaskNote.destroy({ where: byTask, transaction });
  await TaskStatusHistory.destroy({ where: byTask, transaction });
  await TaskAssignee.destroy({ where: byTask, transaction });
  await ActivityLog.destroy({ where: { entityType: "TASK", entityId: { [Op.in]: taskIds } }, transaction });
  await Notification.destroy({ where: { referenceType: "task", referenceId: { [Op.in]: taskIds } }, transaction });
  await Task.destroy({ where: { id: { [Op.in]: taskIds } }, transaction });
};

// Removes a project's members + activity entries (its tasks must already be deleted).
const deleteProjectChildren = async (projectId, transaction) => {
  await ProjectMember.destroy({ where: { projectId }, transaction });
  await ActivityLog.destroy({ where: { entityType: "PROJECT", entityId: projectId }, transaction });
};

module.exports = { deleteTasksCascade, deleteProjectChildren };
