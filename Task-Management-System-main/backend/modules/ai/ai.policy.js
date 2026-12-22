'use strict';

/**
 * Resource-level authorisation for the AI assistant.
 *
 * Route guards enforce the permission grant (`ai:review`, `ai:use`). This
 * module enforces per-project and per-task access and builds the SQL scope that
 * keeps recommendation listings and analyses within the caller's visibility.
 */

const ApiError = require('../../utils/ApiError');
const permissionService = require('../../services/permission.service');
const projectsRepository = require('../projects/projects.repository');
const tasksRepository = require('../tasks/tasks.repository');
const { isOwnTask } = require('../tasks/tasks.policy');

function can(caller, permission) {
  return permissionService.can(caller, permission);
}

async function canReadProjectRow(row, caller) {
  if (!row || !caller) return false;
  if (can(caller, 'project:read:any')) return true;
  if (!can(caller, 'project:read:own')) return false;
  if (Number(row.manager_id) === Number(caller.id)) return true;
  return projectsRepository.isMember(Number(row.id), Number(caller.id));
}

async function canReadProjectById(projectId, caller) {
  const row = await projectsRepository.findById(Number(projectId));
  return canReadProjectRow(row, caller);
}

async function assertProjectReadable(projectId, caller) {
  const row = await projectsRepository.findById(Number(projectId));
  if (!row || !(await canReadProjectRow(row, caller))) {
    throw ApiError.notFound('Project', 'PROJECT_NOT_FOUND');
  }
  return row;
}

async function assertProjectManageable(projectId, caller) {
  const row = await projectsRepository.findById(Number(projectId));
  if (!row) throw ApiError.notFound('Project', 'PROJECT_NOT_FOUND');
  if (can(caller, 'project:update:any')) return row;
  if (
    Number(row.manager_id) === Number(caller.id)
    && can(caller, 'project:update:own')
  ) {
    return row;
  }
  if (!(await canReadProjectRow(row, caller))) {
    throw ApiError.notFound('Project', 'PROJECT_NOT_FOUND');
  }
  throw ApiError.forbidden('You do not have permission to manage this project', 'PROJECT_ACCESS_DENIED');
}

async function assertTaskReadable(taskId, caller) {
  const task = await tasksRepository.findRaw(Number(taskId));
  if (!task) throw ApiError.notFound('Task', 'TASK_NOT_FOUND');
  const allowed = can(caller, 'task:read:any')
    || (can(caller, 'task:read:own') && isOwnTask(caller, task));
  if (!allowed) throw ApiError.notFound('Task', 'TASK_NOT_FOUND');
  return task;
}

async function canReadTaskById(taskId, caller) {
  const task = await tasksRepository.findRaw(Number(taskId));
  if (!task) return false;
  return can(caller, 'task:read:any')
    || (can(caller, 'task:read:own') && isOwnTask(caller, task));
}

function assertTaskUpdatable(task, caller) {
  const allowed = can(caller, 'task:update:any')
    || (can(caller, 'task:update:own') && isOwnTask(caller, task));
  if (!allowed) {
    throw ApiError.forbidden('You do not have permission to update this task', 'TASK_ACCESS_DENIED');
  }
}

function assertCanCreateTasks(caller) {
  if (!can(caller, 'task:create')) {
    throw ApiError.forbidden('You do not have permission to create tasks', 'TASK_CREATE_FORBIDDEN');
  }
}

function assertWorkloadAccess(caller) {
  if (!can(caller, 'time:read:any')) {
    throw ApiError.forbidden(
      'Workload recommendations require permission to read organisation-wide workload',
      'AI_WORKLOAD_FORBIDDEN'
    );
  }
}

function assertGlobalRiskAccess(caller) {
  if (!can(caller, 'project:read:any')) {
    throw ApiError.forbidden(
      'Organisation-wide risk analysis requires project:read:any; run analysis for a specific project instead',
      'AI_GLOBAL_SCOPE_FORBIDDEN'
    );
  }
}

async function canViewRecommendation(row, caller) {
  if (!row || !caller) return false;
  if (Number(row.requested_by) === Number(caller.id)) return true;
  if (!can(caller, 'ai:review')) return false;

  if (row.project_id !== null && row.project_id !== undefined) {
    if (!(await canReadProjectById(row.project_id, caller))) return false;
    if (row.task_id !== null && row.task_id !== undefined) {
      return canReadTaskById(row.task_id, caller);
    }
    return true;
  }
  if (row.task_id !== null && row.task_id !== undefined) {
    return canReadTaskById(row.task_id, caller);
  }
  if (row.kind === 'workload') {
    return can(caller, 'report:read:any') && can(caller, 'time:read:any');
  }
  if (row.kind === 'deadline_risk') {
    return can(caller, 'project:read:any');
  }
  return can(caller, 'audit:read');
}

async function assertCanViewRecommendation(row, caller) {
  if (!(await canViewRecommendation(row, caller))) {
    throw ApiError.notFound('Recommendation', 'RECOMMENDATION_NOT_FOUND');
  }
  return row;
}

/**
 * SQL predicate for listing recommendations visible to the caller.
 * Mirrors `canViewRecommendation`; own recommendations are always visible.
 */
function buildRecommendationListScope(caller) {
  if (can(caller, 'audit:read')) return { clause: null, params: [] };

  const branches = [];
  const params = [];
  branches.push('r.requested_by = ?');
  params.push(Number(caller.id));

  if (can(caller, 'ai:review')) {
    let projectOk = null;
    if (can(caller, 'project:read:any')) {
      projectOk = { sql: '1 = 1', params: [] };
    } else if (can(caller, 'project:read:own')) {
      projectOk = {
        sql: '(p.manager_id = ? OR EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = r.project_id AND pm.user_id = ?))',
        params: [Number(caller.id), Number(caller.id)],
      };
    }

    let taskOk = null;
    if (can(caller, 'task:read:any')) {
      taskOk = { sql: '1 = 1', params: [] };
    } else if (can(caller, 'task:read:own')) {
      taskOk = {
        sql: '(t.assigned_to = ? OR t.created_by = ?)',
        params: [Number(caller.id), Number(caller.id)],
      };
    }

    if (projectOk) {
      if (taskOk) {
        branches.push(`(r.project_id IS NOT NULL AND ${projectOk.sql} AND (r.task_id IS NULL OR ${taskOk.sql}))`);
        params.push(...projectOk.params, ...taskOk.params);
      } else {
        branches.push(`(r.project_id IS NOT NULL AND r.task_id IS NULL AND ${projectOk.sql})`);
        params.push(...projectOk.params);
      }
    }
    if (taskOk) {
      branches.push(`(r.project_id IS NULL AND r.task_id IS NOT NULL AND ${taskOk.sql})`);
      params.push(...taskOk.params);
    }
    if (can(caller, 'report:read:any') && can(caller, 'time:read:any')) {
      branches.push("(r.project_id IS NULL AND r.task_id IS NULL AND r.kind = 'workload')");
    }
    if (can(caller, 'project:read:any')) {
      branches.push("(r.project_id IS NULL AND r.task_id IS NULL AND r.kind = 'deadline_risk')");
    }
  }

  return { clause: branches.join(' OR '), params };
}

module.exports = {
  canReadProjectRow,
  canReadProjectById,
  assertProjectReadable,
  assertProjectManageable,
  assertTaskReadable,
  canReadTaskById,
  assertTaskUpdatable,
  assertCanCreateTasks,
  assertWorkloadAccess,
  assertGlobalRiskAccess,
  canViewRecommendation,
  assertCanViewRecommendation,
  buildRecommendationListScope,
};
