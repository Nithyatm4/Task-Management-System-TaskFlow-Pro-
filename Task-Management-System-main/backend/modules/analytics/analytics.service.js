'use strict';

/**
 * Business rules for management analytics (Phase 8).
 *
 * Every dataset is scoped twice: once by permission ("may this user see
 * organization-wide numbers at all?") and once by row ("which projects, tasks
 * and people may this user count?"). A user with `report:read:own` only ever
 * sees their own numbers, so the analytics endpoints can never be used to
 * enumerate colleagues.
 */

const ApiError = require('../../utils/ApiError');
const pagination = require('../../utils/pagination');
const permissionService = require('../../services/permission.service');
const taskPolicy = require('../tasks/tasks.policy');
const repository = require('./analytics.repository');

const can = (user, permission) => permissionService.can(user, permission);
const canAny = (user, permissions) => permissions.some((permission) => can(user, permission));

// ── scoping ─────────────────────────────────────────────────────────────────

/** Projects the caller may count: all, or only those they manage or belong to. */
function projectScope(user) {
  if (can(user, 'project:read:any')) return { clause: null, params: [] };
  return {
    clause: '(p.manager_id = ? OR EXISTS (SELECT 1 FROM project_members pms WHERE pms.project_id = p.id AND pms.user_id = ?))',
    params: [user.id, user.id],
  };
}

/** Tasks the caller may count: reuses the Phase 5 task visibility policy. */
function taskScope(user) {
  return taskPolicy.visibilityFilter(user);
}

/**
 * Employees the caller may analyse: everyone for managers/leaders, otherwise
 * just the caller themselves.
 */
function employeeScope(user) {
  if (canAny(user, ['report:read:any', 'time:read:any', 'user:read:any'])) {
    return { userIds: null };
  }
  if (can(user, 'report:read:own')) return { userIds: [user.id] };
  throw ApiError.forbidden('You do not have permission to view employee analytics', 'FORBIDDEN');
}

function requireProjectAccess(user) {
  if (canAny(user, ['report:read:any', 'project:read:any', 'project:read:own'])) return;
  throw ApiError.forbidden('You do not have permission to view project analytics', 'FORBIDDEN');
}

function requireTeamAccess(user) {
  if (canAny(user, ['report:read:any', 'time:read:any'])) return;
  throw ApiError.forbidden('You do not have permission to view team analytics', 'FORBIDDEN');
}

// ── endpoints ───────────────────────────────────────────────────────────────

async function overview(user) {
  const scope = projectScope(user);
  const visibility = taskScope(user);

  const [counts, performance, distribution] = await Promise.all([
    repository.overviewCounts({ projectScope: scope, taskScope: visibility }),
    repository.projectPerformance({ scope }),
    repository.taskStatusDistribution({ taskScope: visibility }),
  ]);

  return {
    projects: {
      total: Number(counts?.total_projects || 0),
      active: Number(counts?.active_projects || 0),
      completed: Number(counts?.completed_projects || 0),
      cancelled: Number(counts?.cancelled_projects || 0),
    },
    tasks: {
      total: Number(counts?.total_tasks || 0),
      pending: Number(counts?.pending_tasks || 0),
      overdue: Number(counts?.overdue_tasks || 0),
      completed: Number(counts?.completed_tasks || 0),
    },
    performance: {
      averageProgress: performance?.average_progress ?? 0,
      measuredProjects: Number(performance?.measured_projects || 0),
      fullyCompletedProjects: Number(performance?.fully_completed_projects || 0),
      projectsWithOverdueTasks: Number(performance?.projects_with_overdue_tasks || 0),
    },
    statusDistribution: distribution.map((row) => ({ status: row.status, count: Number(row.count) })),
    generatedAt: new Date().toISOString(),
  };
}

async function projectAnalytics(user, query = {}) {
  requireProjectAccess(user);
  const { page, limit, offset } = pagination.parse({ query });
  const scope = projectScope(user);

  const { rows, total } = await repository.listProjects({
    scope,
    status: query.status,
    departmentId: query.department_id,
    managerId: query.manager_id,
    search: query.search,
    sort: query.sort,
    direction: query.direction,
    limit,
    offset,
  });

  return {
    projects: rows.map(decorateProject),
    page,
    limit,
    total,
  };
}

async function employeeAnalytics(user, query = {}) {
  const scope = employeeScope(user);
  const { page, limit, offset } = pagination.parse({ query });

  const { rows, total } = await repository.listEmployees({
    departmentId: query.department_id,
    teamId: query.team_id,
    search: query.search,
    from: query.from,
    to: query.to,
    userIds: scope.userIds,
    sort: query.sort,
    direction: query.direction,
    limit,
    offset,
  });

  const totalOpenHours = rows.reduce((sum, row) => sum + Number(row.open_estimated_hours || 0), 0);
  const employees = rows.map((row) => ({
    id: row.id,
    name: row.name,
    email: row.email,
    role: row.role,
    jobTitle: row.job_title,
    departmentName: row.department_name,
    capacityHoursPerWeek: row.capacity_hours_per_week,
    totalTasks: Number(row.total_tasks || 0),
    completedTasks: Number(row.completed_tasks || 0),
    openTasks: Number(row.open_tasks || 0),
    overdueTasks: Number(row.overdue_tasks || 0),
    estimatedHours: round(row.estimated_hours),
    openEstimatedHours: round(row.open_estimated_hours),
    actualHours: round(Number(row.actual_minutes || 0) / 60, 2),
    completionRate: row.completion_rate === null ? null : Number(row.completion_rate),
    avgCompletionDays: row.avg_completion_days === null ? null : Number(row.avg_completion_days),
    workloadShare: totalOpenHours > 0
      ? round((Number(row.open_estimated_hours || 0) / totalOpenHours) * 100, 1)
      : 0,
  }));

  return { employees, page, limit, total };
}

async function teamAnalytics(user, query = {}) {
  requireTeamAccess(user);
  const { page, limit, offset } = pagination.parse({ query });

  const [{ rows, total }, distribution] = await Promise.all([
    repository.listTeams({
      departmentId: query.department_id,
      search: query.search,
      sort: query.sort,
      direction: query.direction,
      limit,
      offset,
    }),
    repository.teamStatusDistribution({ departmentId: query.department_id, search: query.search }),
  ]);

  const byTeam = new Map();
  for (const row of distribution) {
    const list = byTeam.get(row.team_id) || [];
    list.push({ status: row.status, count: Number(row.count) });
    byTeam.set(row.team_id, list);
  }

  const teams = rows.map((row) => ({
    id: row.id,
    name: row.name,
    description: row.description,
    departmentName: row.department_name,
    leaderName: row.leader_name,
    memberCount: Number(row.member_count || 0),
    totalTasks: Number(row.total_tasks || 0),
    completedTasks: Number(row.completed_tasks || 0),
    openTasks: Number(row.open_tasks || 0),
    overdueTasks: Number(row.overdue_tasks || 0),
    openEstimatedHours: round(row.open_estimated_hours),
    completionRate: row.completion_rate === null ? null : Number(row.completion_rate),
    projectCount: Number(row.project_count || 0),
    statusDistribution: byTeam.get(row.id) || [],
  }));

  return { teams, page, limit, total };
}

// ── reports ─────────────────────────────────────────────────────────────────

const REPORTS = {
  projects: {
    title: 'Project report',
    filename: 'project-report',
    description: 'Completion, pending work, delays and delivery pace per project.',
    columns: [
      { key: 'name', label: 'Project' },
      { key: 'status', label: 'Status' },
      { key: 'manager_name', label: 'Manager' },
      { key: 'department_name', label: 'Department' },
      { key: 'total_tasks', label: 'Tasks', numeric: true },
      { key: 'completed_tasks', label: 'Completed', numeric: true },
      { key: 'pending_tasks', label: 'Pending', numeric: true },
      { key: 'delayed_tasks', label: 'Delayed', numeric: true },
      { key: 'progress_percent', label: 'Progress %', numeric: true },
      { key: 'avg_completion_days', label: 'Avg Days', numeric: true },
    ],
  },
  employees: {
    title: 'Employee workload report',
    filename: 'employee-workload-report',
    description: 'Workload, completion rates, overdue assignments and estimated versus actual hours.',
    columns: [
      { key: 'name', label: 'Employee' },
      { key: 'role', label: 'Role' },
      { key: 'department_name', label: 'Department' },
      { key: 'open_tasks', label: 'Open', numeric: true },
      { key: 'completed_tasks', label: 'Completed', numeric: true },
      { key: 'overdue_tasks', label: 'Overdue', numeric: true },
      { key: 'completion_rate', label: 'Completion %', numeric: true },
      { key: 'estimated_hours', label: 'Estimated H', numeric: true },
      { key: 'actual_hours', label: 'Actual H', numeric: true },
      { key: 'workload_share', label: 'Workload %', numeric: true },
    ],
  },
  timesheets: {
    title: 'Timesheet report',
    filename: 'timesheet-report',
    description: 'Weekly timesheets with entry counts and total hours.',
    columns: [
      { key: 'user_name', label: 'Employee' },
      { key: 'week_start', label: 'Week Start' },
      { key: 'week_end', label: 'Week End' },
      { key: 'status', label: 'Status' },
      { key: 'entry_count', label: 'Entries', numeric: true },
      { key: 'total_hours', label: 'Hours', numeric: true },
    ],
  },
  overdue: {
    title: 'Overdue task report',
    filename: 'overdue-task-report',
    description: 'Open tasks past their due date, oldest first.',
    columns: [
      { key: 'title', label: 'Task' },
      { key: 'project_name', label: 'Project' },
      { key: 'assignee_name', label: 'Assignee' },
      { key: 'priority', label: 'Priority' },
      { key: 'status', label: 'Status' },
      { key: 'due_date', label: 'Due Date' },
      { key: 'days_late', label: 'Days Late', numeric: true },
      { key: 'estimated_hours', label: 'Estimated H', numeric: true },
    ],
  },
  teams: {
    title: 'Team performance report',
    filename: 'team-performance-report',
    description: 'Completion rates, workload and project participation per team.',
    columns: [
      { key: 'name', label: 'Team' },
      { key: 'leader_name', label: 'Leader' },
      { key: 'department_name', label: 'Department' },
      { key: 'member_count', label: 'Members', numeric: true },
      { key: 'open_tasks', label: 'Open', numeric: true },
      { key: 'completed_tasks', label: 'Completed', numeric: true },
      { key: 'overdue_tasks', label: 'Overdue', numeric: true },
      { key: 'completion_rate', label: 'Completion %', numeric: true },
      { key: 'project_count', label: 'Projects', numeric: true },
    ],
  },
};

const REPORT_KINDS = Object.keys(REPORTS);

function round(value, decimals = 1) {
  const number = Number(value || 0);
  return Number.isFinite(number) ? Number(number.toFixed(decimals)) : 0;
}

/** Project analytics row for the UI (camelCase, trend direction included). */
function decorateProject(row) {
  const last30 = Number(row.completed_last_30_days || 0);
  const prev30 = Number(row.completed_prev_30_days || 0);
  return {
    id: row.id,
    name: row.name,
    code: row.code,
    status: row.status,
    priority: row.priority,
    startDate: row.start_date,
    endDate: row.end_date,
    managerName: row.manager_name,
    departmentName: row.department_name,
    totalTasks: Number(row.total_tasks || 0),
    completedTasks: Number(row.completed_tasks || 0),
    activeTasks: Number(row.active_tasks || 0),
    blockedTasks: Number(row.blocked_tasks || 0),
    pendingTasks: Number(row.pending_tasks || 0),
    delayedTasks: Number(row.delayed_tasks || 0),
    estimatedHours: round(row.estimated_hours, 2),
    progressPercent: Number(row.progress_percent || 0),
    avgCompletionDays: row.avg_completion_days === null ? null : Number(row.avg_completion_days),
    completedLast30Days: last30,
    completedPrev30Days: prev30,
    trend: last30 > prev30 ? 'up' : last30 < prev30 ? 'down' : 'flat',
  };
}

/** Project analytics rows, trimmed to the report columns. */
function projectReportRows(rows) {
  return rows.map((row) => ({
    name: row.name,
    status: row.status,
    manager_name: row.manager_name,
    department_name: row.department_name,
    total_tasks: Number(row.total_tasks || 0),
    completed_tasks: Number(row.completed_tasks || 0),
    pending_tasks: Number(row.pending_tasks || 0),
    delayed_tasks: Number(row.delayed_tasks || 0),
    progress_percent: Number(row.progress_percent || 0),
    avg_completion_days: row.avg_completion_days === null ? null : Number(row.avg_completion_days),
  }));
}

function employeeReportRows(rows) {
  const totalOpenHours = rows.reduce((sum, row) => sum + Number(row.open_estimated_hours || 0), 0);
  return rows.map((row) => ({
    name: row.name,
    role: row.role,
    department_name: row.department_name,
    open_tasks: Number(row.open_tasks || 0),
    completed_tasks: Number(row.completed_tasks || 0),
    overdue_tasks: Number(row.overdue_tasks || 0),
    completion_rate: row.completion_rate === null ? null : Number(row.completion_rate),
    estimated_hours: round(row.estimated_hours),
    actual_hours: round(Number(row.actual_minutes || 0) / 60, 2),
    workload_share: totalOpenHours > 0
      ? round((Number(row.open_estimated_hours || 0) / totalOpenHours) * 100, 1)
      : 0,
  }));
}

/** Runs one report kind and returns display-ready rows for JSON or export. */
async function buildReportRows(user, kind, query) {
  switch (kind) {
    case 'projects': {
      requireProjectAccess(user);
      const { rows } = await repository.listProjects({
        scope: projectScope(user),
        status: query.status,
        departmentId: query.department_id,
        search: query.search,
        sort: 'name',
        direction: 'asc',
        limit: repository.REPORT_ROW_LIMIT,
        offset: 0,
      });
      return projectReportRows(rows);
    }
    case 'employees': {
      const scope = employeeScope(user);
      const { rows } = await repository.listEmployees({
        departmentId: query.department_id,
        teamId: query.team_id,
        search: query.search,
        from: query.from,
        to: query.to,
        userIds: scope.userIds,
        sort: 'name',
        direction: 'asc',
        limit: repository.REPORT_ROW_LIMIT,
        offset: 0,
      });
      return employeeReportRows(rows);
    }
    case 'timesheets': {
      const all = canAny(user, ['report:read:any', 'time:read:any']);
      if (!all && !can(user, 'time:read:own')) {
        throw ApiError.forbidden('You do not have permission to view timesheet reports', 'FORBIDDEN');
      }
      const status = query.status && ['draft', 'submitted', 'approved', 'rejected'].includes(query.status)
        ? query.status
        : undefined;
      return repository.timesheetRows({
        userId: query.user_id,
        status,
        from: query.from,
        to: query.to,
        selfId: all ? undefined : user.id,
      });
    }
    case 'overdue': {
      const all = canAny(user, ['report:read:any', 'task:read:any']);
      if (!all && !can(user, 'task:read:own')) {
        throw ApiError.forbidden('You do not have permission to view overdue reports', 'FORBIDDEN');
      }
      return repository.overdueRows({
        taskScope: all ? taskScope(user) : { clause: '(t.assigned_to = ? OR t.created_by = ?)', params: [user.id, user.id] },
      });
    }
    case 'teams': {
      requireTeamAccess(user);
      const { rows } = await repository.listTeams({
        departmentId: query.department_id,
        search: query.search,
        sort: 'name',
        direction: 'asc',
        limit: repository.REPORT_ROW_LIMIT,
        offset: 0,
      });
      return rows.map((row) => ({
        name: row.name,
        leader_name: row.leader_name,
        department_name: row.department_name,
        member_count: Number(row.member_count || 0),
        open_tasks: Number(row.open_tasks || 0),
        completed_tasks: Number(row.completed_tasks || 0),
        overdue_tasks: Number(row.overdue_tasks || 0),
        completion_rate: row.completion_rate === null ? null : Number(row.completion_rate),
        project_count: Number(row.project_count || 0),
      }));
    }
    default:
      throw ApiError.notFound('Report', 'REPORT_NOT_FOUND');
  }
}

async function report(user, kind, query = {}) {
  const definition = REPORTS[kind];
  if (!definition) throw ApiError.notFound('Report', 'REPORT_NOT_FOUND');

  const rows = await buildReportRows(user, kind, query);
  return {
    kind,
    title: definition.title,
    description: definition.description,
    generatedAt: new Date().toISOString(),
    filters: {
      from: query.from || null,
      to: query.to || null,
      status: query.status || null,
      departmentId: query.department_id || null,
      teamId: query.team_id || null,
      userId: query.user_id || null,
    },
    columns: definition.columns,
    rows,
  };
}

async function exportReport(user, kind, query = {}) {
  if (!can(user, 'report:export')) {
    throw ApiError.forbidden('You do not have permission to export reports', 'EXPORT_FORBIDDEN');
  }
  const definition = REPORTS[kind];
  if (!definition) throw ApiError.notFound('Report', 'REPORT_NOT_FOUND');

  const rows = await buildReportRows(user, kind, query);
  const filterBits = [
    query.from && `from ${query.from}`,
    query.to && `to ${query.to}`,
    query.status && `status ${query.status}`,
  ].filter(Boolean).join(', ');

  return {
    format: query.format || 'csv',
    filenameBase: definition.filename,
    title: definition.title,
    subtitle: definition.description,
    meta: `Generated ${new Date().toISOString().slice(0, 10)}${filterBits ? ` | ${filterBits}` : ''} | ${rows.length} rows`,
    columns: definition.columns,
    rows,
  };
}

module.exports = {
  overview,
  projectAnalytics,
  employeeAnalytics,
  teamAnalytics,
  report,
  exportReport,
  REPORT_KINDS,
};
