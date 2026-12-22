'use strict';

/**
 * Data access for the AI assistant module.
 *
 * All SQL is parameterised. Authorization is resolved before these methods are
 * called (see `ai.policy.js`); scoped read queries additionally apply the
 * caller's visibility predicate so list/analysis queries cannot leak rows from
 * projects or tasks the caller could not open directly.
 */

const db = require('../../config/database');
const ApiError = require('../../utils/ApiError');

const RECOMMENDATION_SELECT = `
  SELECT r.id, r.kind, r.project_id, r.task_id, r.requested_by, r.model,
         r.prompt_version, r.input_hash, r.output_json, r.status,
         r.reviewed_by, r.reviewed_at, r.review_note, r.created_at,
         rq.name AS requester_name,
         rv.name AS reviewer_name
    FROM ai_recommendations r
    LEFT JOIN users rq ON rq.id = r.requested_by
    LEFT JOIN users rv ON rv.id = r.reviewed_by`;

function buildRecommendationWhere({ scope, kind, status, projectId, taskId }) {
  const conditions = [];
  const params = [];
  if (scope?.clause) {
    conditions.push(`(${scope.clause})`);
    params.push(...(scope.params || []));
  }
  if (kind) {
    conditions.push('r.kind = ?');
    params.push(kind);
  }
  if (status) {
    conditions.push('r.status = ?');
    params.push(status);
  }
  if (projectId !== null && projectId !== undefined) {
    conditions.push('r.project_id = ?');
    params.push(projectId);
  }
  if (taskId !== null && taskId !== undefined) {
    conditions.push('r.task_id = ?');
    params.push(taskId);
  }
  return { where: conditions.length ? `WHERE ${conditions.join(' AND ')}` : '', params };
}

const FROM_WITH_SCOPE_JOINS = `
  FROM ai_recommendations r
  LEFT JOIN projects p ON p.id = r.project_id
  LEFT JOIN tasks t ON t.id = r.task_id`;

async function listRecommendations({ scope, kind, status, projectId, taskId, limit = 20, offset = 0 }) {
  const { where, params } = buildRecommendationWhere({ scope, kind, status, projectId, taskId });
  const rows = await db.query(
    `${RECOMMENDATION_SELECT} ${where}
     ORDER BY r.created_at DESC, r.id DESC
     LIMIT ? OFFSET ?`,
    [...params, limit, offset]
  );
  const totalRow = await db.queryOne(
    `SELECT COUNT(*) AS total ${FROM_WITH_SCOPE_JOINS} ${where}`,
    params
  );
  return { rows, total: Number(totalRow?.total || 0) };
}

async function findRecommendationById(id) {
  return db.queryOne(`${RECOMMENDATION_SELECT} WHERE r.id = ? LIMIT 1`, [id]);
}

async function findRecommendationRaw(id) {
  return db.queryOne('SELECT * FROM ai_recommendations WHERE id = ? LIMIT 1', [id]);
}

async function countByRequesterSince(userId, sinceIso) {
  const row = await db.queryOne(
    `SELECT COUNT(*) AS total FROM ai_recommendations
      WHERE requested_by = ? AND created_at >= ?`,
    [userId, sinceIso]
  );
  return Number(row?.total || 0);
}

async function createRecommendation({
  kind, projectId, taskId, requestedBy, model, promptVersion, inputHash, outputJson,
}) {
  const { insertId } = await db.execute(
    `INSERT INTO ai_recommendations
       (kind, project_id, task_id, requested_by, model, prompt_version,
        input_hash, output_json, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending')`,
    [
      kind,
      projectId ?? null,
      taskId ?? null,
      requestedBy,
      model,
      promptVersion ?? null,
      inputHash,
      outputJson,
    ]
  );
  return Number(insertId);
}

async function reviewRecommendation(id, { status, reviewedBy, reviewedAt, reviewNote }) {
  const { affectedRows } = await db.execute(
    `UPDATE ai_recommendations
        SET status = ?,
            reviewed_by = ?,
            reviewed_at = ?,
            review_note = ?
      WHERE id = ? AND status = 'pending'`,
    [status, reviewedBy, reviewedAt, reviewNote ?? null, id]
  );
  return affectedRows > 0;
}

// ─────────────────────────── project context queries ───────────────────────────

async function listProjectTaskTitles(projectId) {
  return db.query(
    `SELECT title FROM tasks
      WHERE project_id = ? AND archived_at IS NULL
      ORDER BY created_at ASC, id ASC
      LIMIT 500`,
    [projectId]
  );
}

async function dependencyCounts(taskId) {
  const row = await db.queryOne(
    `SELECT
       (SELECT COUNT(*) FROM task_dependencies d
          JOIN tasks dep ON dep.id = d.depends_on_task_id
         WHERE d.task_id = ? AND d.is_mandatory = 1 AND d.waived_at IS NULL
           AND dep.status NOT IN ('completed','done','cancelled')) AS openDependencies,
       (SELECT COUNT(*) FROM task_dependencies d
          JOIN tasks dep ON dep.id = d.task_id
         WHERE d.depends_on_task_id = ? AND d.is_mandatory = 1 AND d.waived_at IS NULL
           AND dep.status NOT IN ('completed','done','cancelled')) AS openDependents`,
    [taskId, taskId]
  );
  return {
    openDependencies: Number(row?.openDependencies || 0),
    openDependents: Number(row?.openDependents || 0),
  };
}

async function listProjectMilestones(projectId) {
  return db.query(
    `SELECT id, project_id, name, description, due_date, status, completed_at,
            created_at, updated_at
       FROM project_milestones
      WHERE project_id = ?
      ORDER BY (due_date IS NULL), due_date ASC, id ASC`,
    [projectId]
  );
}

/**
 * Task details visible to the caller for project summaries and priority
 * context. `canReadAny` removes the task ownership restriction.
 */
async function listAccessibleProjectTasks(projectId, { canReadAny, userId, limit = 300 }) {
  const conditions = ['t.project_id = ?', 't.archived_at IS NULL'];
  const params = [projectId];
  if (!canReadAny) {
    conditions.push('(t.assigned_to = ? OR t.created_by = ?)');
    params.push(userId, userId);
  }
  params.push(limit);
  return db.query(
    `SELECT t.id, t.title, t.description, t.priority, t.status, t.due_date,
            t.estimated_hours, t.completed_at, t.updated_at, t.created_at,
            t.assigned_to, t.created_by, t.project_id,
            u.name AS assignee_name,
            (SELECT COUNT(*) FROM task_dependencies d
               JOIN tasks dep ON dep.id = d.depends_on_task_id
              WHERE d.task_id = t.id AND d.is_mandatory = 1 AND d.waived_at IS NULL
                AND dep.status NOT IN ('completed','done','cancelled')) AS open_dependencies
       FROM tasks t
       LEFT JOIN users u ON u.id = t.assigned_to
      WHERE ${conditions.join(' AND ')}
      ORDER BY t.updated_at DESC, t.id DESC
      LIMIT ?`,
    params
  );
}

// ─────────────────────────── risk analysis queries ───────────────────────────

async function listRiskTasks({ projectId = null, canReadAny, userId, limit = 500 }) {
  const conditions = [
    't.archived_at IS NULL',
    "t.status NOT IN ('completed','done','cancelled')",
    '(p.id IS NULL OR p.archived_at IS NULL)',
  ];
  const params = [];
  if (projectId !== null && projectId !== undefined) {
    conditions.push('t.project_id = ?');
    params.push(projectId);
  }
  if (!canReadAny) {
    conditions.push('(t.assigned_to = ? OR t.created_by = ?)');
    params.push(userId, userId);
  }
  params.push(limit);
  return db.query(
    `SELECT t.id, t.title, t.status, t.priority, t.due_date, t.estimated_hours,
            t.project_id, p.name AS project_name, p.priority AS project_priority,
            p.status AS project_status, p.end_date AS project_end_date,
            t.assigned_to, u.name AS assignee_name,
            (SELECT COUNT(*) FROM task_dependencies d
               JOIN tasks dep ON dep.id = d.depends_on_task_id
              WHERE d.task_id = t.id AND d.is_mandatory = 1 AND d.waived_at IS NULL
                AND dep.status NOT IN ('completed','done','cancelled')) AS open_dependencies,
            (SELECT COUNT(*) FROM task_dependencies d
               JOIN tasks dep ON dep.id = d.task_id
              WHERE d.depends_on_task_id = t.id AND d.is_mandatory = 1 AND d.waived_at IS NULL
                AND dep.status NOT IN ('completed','done','cancelled')) AS open_dependents,
            COALESCE((SELECT SUM(te.minutes) FROM time_entries te
                       WHERE te.task_id = t.id AND te.status <> 'rejected'), 0) AS actual_minutes,
            (SELECT MAX(th.created_at) FROM task_history th WHERE th.task_id = t.id) AS last_history_at,
            (SELECT MAX(al.created_at) FROM activity_logs al WHERE al.task_id = t.id) AS last_activity_at,
            t.updated_at, t.created_at
       FROM tasks t
       LEFT JOIN projects p ON p.id = t.project_id
       LEFT JOIN users u ON u.id = t.assigned_to
      WHERE ${conditions.join(' AND ')}
      ORDER BY (t.due_date IS NULL) ASC, t.due_date ASC, t.id ASC
      LIMIT ?`,
    params
  );
}

async function listRiskProjects({ projectId = null, asOfDate, limit = 200 }) {
  const conditions = [
    'p.archived_at IS NULL',
    "p.status IN ('planning','active','on_hold')",
  ];
  const params = [asOfDate, asOfDate];
  if (projectId !== null && projectId !== undefined) {
    conditions.push('p.id = ?');
    params.push(projectId);
  }
  params.push(limit);
  return db.query(
    `SELECT p.id, p.name, p.status, p.priority, p.start_date, p.end_date,
            u.name AS manager_name,
            (SELECT COUNT(*) FROM tasks t
              WHERE t.project_id = p.id AND t.archived_at IS NULL
                AND t.status <> 'cancelled') AS total_task_count,
            (SELECT COUNT(*) FROM tasks t
              WHERE t.project_id = p.id AND t.archived_at IS NULL
                AND t.status IN ('done','completed')) AS completed_task_count,
            (SELECT COUNT(*) FROM tasks t
              WHERE t.project_id = p.id AND t.archived_at IS NULL
                AND t.status NOT IN ('done','completed','cancelled')) AS open_task_count,
            (SELECT COUNT(*) FROM tasks t
              WHERE t.project_id = p.id AND t.archived_at IS NULL
                AND t.status = 'blocked') AS blocked_task_count,
            (SELECT COUNT(*) FROM tasks t
              WHERE t.project_id = p.id AND t.archived_at IS NULL
                AND t.status NOT IN ('done','completed','cancelled')
                AND t.due_date IS NOT NULL AND t.due_date < ?) AS overdue_task_count,
            (SELECT COUNT(*) FROM project_milestones m
              WHERE m.project_id = p.id
                AND m.status NOT IN ('completed','cancelled')) AS total_milestone_count,
            (SELECT COUNT(*) FROM project_milestones m
              WHERE m.project_id = p.id AND m.status = 'completed') AS completed_milestone_count,
            (SELECT COUNT(*) FROM project_milestones m
              WHERE m.project_id = p.id
                AND m.status NOT IN ('completed','cancelled')
                AND m.due_date IS NOT NULL AND m.due_date < ?) AS overdue_milestone_count
       FROM projects p
       LEFT JOIN users u ON u.id = p.manager_id
      WHERE ${conditions.join(' AND ')}
      ORDER BY p.id ASC
      LIMIT ?`,
    params
  );
}

// ─────────────────────────── workload queries ───────────────────────────

async function listWorkloadTasks({ projectId = null, taskId = null, canReadAny, userId, limit = 80 }) {
  const conditions = [
    't.archived_at IS NULL',
    "t.status NOT IN ('completed','done','cancelled')",
    '(p.id IS NULL OR p.archived_at IS NULL)',
  ];
  const params = [];
  if (projectId !== null && projectId !== undefined) {
    conditions.push('t.project_id = ?');
    params.push(projectId);
  }
  if (taskId !== null && taskId !== undefined) {
    conditions.push('t.id = ?');
    params.push(taskId);
  }
  if (!canReadAny) {
    conditions.push('(t.assigned_to = ? OR t.created_by = ?)');
    params.push(userId, userId);
  }
  params.push(limit);
  return db.query(
    `SELECT t.id, t.title, t.description, t.tags, t.priority, t.status,
            t.due_date, t.estimated_hours, t.project_id,
            p.name AS project_name, p.priority AS project_priority,
            t.assigned_to, u.name AS assignee_name
       FROM tasks t
       LEFT JOIN projects p ON p.id = t.project_id
       LEFT JOIN users u ON u.id = t.assigned_to
      WHERE ${conditions.join(' AND ')}
      ORDER BY CASE t.priority
                 WHEN 'critical' THEN 0 WHEN 'high' THEN 1
                 WHEN 'medium' THEN 2 WHEN 'low' THEN 3 ELSE 4 END,
               (t.due_date IS NULL) ASC, t.due_date ASC, t.id ASC
      LIMIT ?`,
    params
  );
}

async function listWorkloadCandidates({ projectId = null, weekStart, weekEnd, asOfDate }) {
  const scoped = projectId !== null && projectId !== undefined;
  const params = [];
  let projectRoleSelect = 'NULL AS "projectRole",';
  if (scoped) {
    projectRoleSelect =
      '(SELECT pm.project_role FROM project_members pm WHERE pm.project_id = ? AND pm.user_id = u.id) AS "projectRole",';
    params.push(projectId);
  }
  params.push(asOfDate, weekStart, weekEnd);
  if (scoped) params.push(projectId);

  return db.query(
    `SELECT u.id AS "userId", u.name, u.role, u.job_title AS "jobTitle",
            u.department_id AS "departmentId", d.name AS "departmentName",
            u.capacity_hours_per_week AS "capacityHoursPerWeek",
            ${projectRoleSelect}
            (SELECT COUNT(*) FROM tasks t
              WHERE t.assigned_to = u.id AND t.archived_at IS NULL
                AND t.status NOT IN ('completed','done','cancelled')) AS "openTasks",
            (SELECT COUNT(*) FROM tasks t
              WHERE t.assigned_to = u.id AND t.archived_at IS NULL
                AND t.status NOT IN ('completed','done','cancelled')
                AND t.estimated_hours IS NULL) AS "unestimatedOpenTasks",
            COALESCE((SELECT SUM(COALESCE(t.estimated_hours, 0)) FROM tasks t
              WHERE t.assigned_to = u.id AND t.archived_at IS NULL
                AND t.status NOT IN ('completed','done','cancelled')), 0) AS "openEstimatedHours",
            (SELECT COUNT(*) FROM tasks t
              WHERE t.assigned_to = u.id AND t.archived_at IS NULL
                AND t.status NOT IN ('completed','done','cancelled')
                AND t.due_date IS NOT NULL AND t.due_date < ?) AS "overdueTasks",
            COALESCE((SELECT SUM(te.minutes) FROM time_entries te
              WHERE te.user_id = u.id AND te.entry_date >= ? AND te.entry_date <= ?
                AND te.status <> 'rejected'), 0) AS "actualWeekMinutes"
       FROM users u
       LEFT JOIN departments d ON d.id = u.department_id
      WHERE u.is_active = 1 AND u.role <> 'viewer'
        ${scoped ? 'AND EXISTS (SELECT 1 FROM project_members pm2 WHERE pm2.project_id = ? AND pm2.user_id = u.id)' : ''}
      ORDER BY u.name COLLATE NOCASE ASC, u.id ASC
      LIMIT 250`,
    params
  );
}

// ─────────────────────────── transactional apply operations ───────────────────────────

/**
 * Create selected generated tasks, subtasks and dependency links and mark the
 * accepted recommendation as applied, all inside one transaction.
 */
async function applyTaskGeneration({
  recommendationId,
  projectId,
  actorId,
  selectedSuggestions,
  envelope,
}) {
  return db.transaction(async (handle) => {
    const fresh = handle
      .prepare('SELECT status FROM ai_recommendations WHERE id = ?')
      .get(recommendationId);
    if (!fresh) throw ApiError.notFound('Recommendation', 'RECOMMENDATION_NOT_FOUND');
    if (fresh.status !== 'accepted') {
      throw ApiError.conflict(
        'Only an accepted recommendation can be applied',
        'RECOMMENDATION_NOT_ACCEPTED'
      );
    }

    const insertMain = handle.prepare(
      `INSERT INTO tasks
         (title, description, priority, status, due_date, estimated_hours,
          created_by, project_id, assigned_to, parent_task_id)
       VALUES (?, ?, ?, 'todo', ?, ?, ?, ?, NULL, NULL)`
    );
    const insertSubtask = handle.prepare(
      `INSERT INTO tasks
         (title, description, priority, status, estimated_hours,
          created_by, project_id, assigned_to, parent_task_id)
       VALUES (?, NULL, ?, 'todo', ?, ?, ?, NULL, ?)`
    );
    const insertHistory = handle.prepare(
      `INSERT INTO task_history
         (task_id, changed_by, action, field_name, old_value, new_value)
       VALUES (?, ?, 'created', NULL, NULL, ?)`
    );
    const insertDependency = handle.prepare(
      `INSERT INTO task_dependencies
         (task_id, depends_on_task_id, dependency_type, is_mandatory, lag_days, created_by)
       VALUES (?, ?, 'finish_to_start', 1, 0, ?)`
    );

    const idByRef = new Map();
    const createdTasks = [];
    let subtaskCount = 0;

    for (const suggestion of selectedSuggestions) {
      const result = insertMain.run(
        suggestion.title,
        suggestion.description,
        suggestion.priority,
        suggestion.dueDate,
        suggestion.estimatedHours,
        actorId,
        projectId
      );
      const taskId = Number(result.lastInsertRowid);
      idByRef.set(suggestion.ref, taskId);
      insertHistory.run(
        taskId,
        actorId,
        `Created from accepted AI recommendation #${recommendationId}`
      );

      const subtaskIds = [];
      for (const subtask of suggestion.subtasks || []) {
        const subResult = insertSubtask.run(
          subtask.title,
          suggestion.priority,
          subtask.estimatedHours,
          actorId,
          projectId,
          taskId
        );
        const subtaskId = Number(subResult.lastInsertRowid);
        subtaskIds.push(subtaskId);
        subtaskCount += 1;
        insertHistory.run(
          subtaskId,
          actorId,
          `Created as subtask from accepted AI recommendation #${recommendationId}`
        );
      }

      createdTasks.push({
        ref: suggestion.ref,
        taskId,
        title: suggestion.title,
        priority: suggestion.priority,
        estimatedHours: suggestion.estimatedHours,
        dueDate: suggestion.dueDate,
        subtaskIds,
        dependsOnRefs: [...(suggestion.dependsOn || [])],
      });
    }

    let dependencyCount = 0;
    for (const suggestion of selectedSuggestions) {
      const taskId = idByRef.get(suggestion.ref);
      for (const dependencyRef of suggestion.dependsOn || []) {
        const dependsOnTaskId = idByRef.get(dependencyRef);
        if (!dependsOnTaskId) {
          throw ApiError.conflict(
            'A selected task depends on a suggestion that was not selected',
            'DEPENDENCY_NOT_SELECTED'
          );
        }
        insertDependency.run(taskId, dependsOnTaskId, actorId);
        dependencyCount += 1;
      }
    }

    const application = {
      kind: 'task_generation',
      appliedAt: new Date().toISOString(),
      appliedBy: actorId,
      recommendationId,
      projectId,
      taskCount: createdTasks.length,
      subtaskCount,
      dependencyCount,
      createdTasks,
    };
    const updatedOutput = { ...envelope, application };
    const update = handle.prepare(
      `UPDATE ai_recommendations
          SET status = 'applied',
              output_json = ?
        WHERE id = ? AND status = 'accepted'`
    ).run(JSON.stringify(updatedOutput), recommendationId);
    if (update.changes !== 1) {
      throw ApiError.conflict(
        'The recommendation state changed while applying',
        'RECOMMENDATION_STATE_CHANGED'
      );
    }

    return application;
  });
}

/** Update a task's priority and mark an accepted priority recommendation applied. */
async function applyPriority({
  recommendationId,
  taskId,
  actorId,
  newPriority,
  envelope,
}) {
  return db.transaction(async (handle) => {
    const fresh = handle
      .prepare('SELECT status FROM ai_recommendations WHERE id = ?')
      .get(recommendationId);
    if (!fresh) throw ApiError.notFound('Recommendation', 'RECOMMENDATION_NOT_FOUND');
    if (fresh.status !== 'accepted') {
      throw ApiError.conflict(
        'Only an accepted recommendation can be applied',
        'RECOMMENDATION_NOT_ACCEPTED'
      );
    }

    const task = handle
      .prepare('SELECT id, title, priority, status, archived_at, project_id FROM tasks WHERE id = ?')
      .get(taskId);
    if (!task) throw ApiError.notFound('Task', 'TASK_NOT_FOUND');
    if (task.archived_at) {
      throw ApiError.conflict('Archived tasks cannot have their priority updated', 'TASK_ARCHIVED');
    }

    const previousPriority = task.priority;
    const changed = previousPriority !== newPriority;
    if (changed) {
      handle
        .prepare(
          `UPDATE tasks
              SET priority = ?,
                  updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
            WHERE id = ?`
        )
        .run(newPriority, taskId);
      handle
        .prepare(
          `INSERT INTO task_history
             (task_id, changed_by, action, field_name, old_value, new_value)
           VALUES (?, ?, 'priority_changed', 'priority', ?, ?)`
        )
        .run(taskId, actorId, previousPriority, newPriority);
    }

    const application = {
      kind: 'priority',
      appliedAt: new Date().toISOString(),
      appliedBy: actorId,
      recommendationId,
      taskId,
      previousPriority,
      newPriority,
      changed,
    };
    const updatedOutput = { ...envelope, application };
    const update = handle.prepare(
      `UPDATE ai_recommendations
          SET status = 'applied',
              output_json = ?
        WHERE id = ? AND status = 'accepted'`
    ).run(JSON.stringify(updatedOutput), recommendationId);
    if (update.changes !== 1) {
      throw ApiError.conflict(
        'The recommendation state changed while applying',
        'RECOMMENDATION_STATE_CHANGED'
      );
    }

    return application;
  });
}

module.exports = {
  listRecommendations,
  findRecommendationById,
  findRecommendationRaw,
  countByRequesterSince,
  createRecommendation,
  reviewRecommendation,
  listProjectTaskTitles,
  dependencyCounts,
  listProjectMilestones,
  listAccessibleProjectTasks,
  listRiskTasks,
  listRiskProjects,
  listWorkloadTasks,
  listWorkloadCandidates,
  applyTaskGeneration,
  applyPriority,
};
