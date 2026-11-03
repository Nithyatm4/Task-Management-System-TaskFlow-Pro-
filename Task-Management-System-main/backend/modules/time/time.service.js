'use strict';

/**
 * Time tracking, timesheets, workload and workforce reporting.
 *
 * Business rules enforced here:
 *  - one running timer per user (also guarded by a partial unique index);
 *  - a user can only modify their own entries, and only while the weekly
 *    timesheet is `draft` or `rejected`;
 *  - submitted/approved timesheets are immutable, so "edit history" is the
 *    audit trail rather than silent changes;
 *  - approvers cannot approve their own timesheet;
 *  - workload is estimated from task estimates spread across working days and
 *    compared with each user's configurable weekly capacity.
 */

const ApiError = require('../../utils/ApiError');
const audit = require('../../services/audit.service');
const permissionService = require('../../services/permission.service');
const repository = require('./time.repository');

const HOUR = 60;
const DAY_MS = 24 * 60 * 60 * 1000;
const WEEKDAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

// ── date helpers (date-only strings, UTC arithmetic) ────────────────────────

const pad = (value) => String(value).padStart(2, '0');

/** "Today" in the server's local timezone (the deployment uses Asia/Kolkata). */
function today() {
  const now = new Date();
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function parseDay(day) {
  return new Date(`${day}T00:00:00.000Z`);
}

function formatDay(date) {
  return date.toISOString().slice(0, 10);
}

function addDays(day, amount) {
  const date = parseDay(day);
  date.setUTCDate(date.getUTCDate() + amount);
  return formatDay(date);
}

function dayOfWeek(day) {
  return parseDay(day).getUTCDay();
}

/** Monday of the week that contains `day`. */
function weekStartOf(day) {
  return addDays(day, -((dayOfWeek(day) + 6) % 7));
}

function weekEndOf(day) {
  return addDays(weekStartOf(day), 6);
}

function monthBounds(month) {
  const [year, monthNumber] = month.split('-').map(Number);
  const from = `${month}-01`;
  const lastDay = new Date(Date.UTC(year, monthNumber, 0));
  return { from, to: formatDay(lastDay) };
}

function isWeekend(day) {
  const dow = dayOfWeek(day);
  return dow === 0 || dow === 6;
}

function eachDay(from, to) {
  const days = [];
  for (let day = from; day <= to; day = addDays(day, 1)) days.push(day);
  return days;
}

function minDay(a, b) {
  return a < b ? a : b;
}

function maxDay(a, b) {
  return a > b ? a : b;
}

function workingDaysBetween(from, to) {
  if (from > to) return 0;
  return eachDay(from, to).filter((day) => !isWeekend(day)).length;
}

function round(value, decimals = 2) {
  if (value === null || value === undefined || Number.isNaN(value)) return null;
  const factor = 10 ** decimals;
  return Math.round(Number(value) * factor) / factor;
}

// ── mappers ─────────────────────────────────────────────────────────────────

function toEntry(row) {
  if (!row) return null;
  const minutes = row.minutes === null || row.minutes === undefined ? null : Number(row.minutes);
  return {
    id: Number(row.id),
    userId: Number(row.user_id),
    userName: row.user_name || null,
    taskId: row.task_id ? Number(row.task_id) : null,
    taskTitle: row.task_title || null,
    projectId: row.project_id ? Number(row.project_id) : null,
    projectName: row.project_name || null,
    timesheetId: row.timesheet_id ? Number(row.timesheet_id) : null,
    entryDate: row.entry_date,
    startedAt: row.started_at || null,
    endedAt: row.ended_at || null,
    minutes,
    hours: minutes === null ? null : round(minutes / HOUR),
    description: row.description || null,
    billable: Boolean(row.billable),
    status: row.status,
    running: Boolean(row.started_at && !row.ended_at && minutes === null),
    approvedBy: row.approved_by ? Number(row.approved_by) : null,
    approvedByName: row.approved_by_name || null,
    approvedAt: row.approved_at || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toTimesheet(row, entries = null) {
  if (!row) return null;
  const totalMinutes = row.total_minutes === undefined
    ? (entries || []).reduce((sum, entry) => sum + Number(entry.minutes || 0), 0)
    : Number(row.total_minutes);
  return {
    id: Number(row.id),
    userId: Number(row.user_id),
    userName: row.user_name || null,
    weekStart: row.week_start,
    weekEnd: row.week_end,
    status: row.status,
    submittedAt: row.submitted_at || null,
    reviewedBy: row.reviewed_by ? Number(row.reviewed_by) : null,
    reviewedByName: row.reviewed_by_name || null,
    reviewedAt: row.reviewed_at || null,
    reviewComment: row.review_comment || null,
    entryCount: row.entry_count === undefined ? (entries || []).length : Number(row.entry_count),
    totalMinutes,
    totalHours: round(totalMinutes / HOUR),
    entries: entries ? entries.map(toEntry) : undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

// ── access control ──────────────────────────────────────────────────────────

async function can(user, permission) {
  return Boolean(await permissionService.check(user, permission));
}

async function assertReadAccess(user, targetUserId) {
  if (Number(targetUserId) === Number(user.id)) return true;
  if (await can(user, 'time:read:any')) return true;
  throw ApiError.forbidden('You can only access your own time records', 'TIME_ACCESS_DENIED');
}

async function assertTaskAccess(user, task) {
  if (!task || task.archived_at) throw ApiError.notFound('Task', 'TASK_NOT_FOUND');
  if (await can(user, 'task:read:any')) return task;
  if (Number(task.assigned_to) === Number(user.id) || Number(task.created_by) === Number(user.id)) {
    return task;
  }
  throw ApiError.forbidden('You do not have access to that task', 'TASK_ACCESS_DENIED');
}

/**
 * Resolve the optional task/project pair and enforce that the project (when it
 * is not inherited from an accessible task) is one the caller belongs to.
 */
async function resolveTaskProject(user, body) {
  let task = null;
  let projectId = body.project_id ? Number(body.project_id) : null;

  if (body.task_id) {
    task = await repository.findTask(body.task_id);
    await assertTaskAccess(user, task);
    if (task.project_id) {
      if (projectId && projectId !== Number(task.project_id)) {
        throw ApiError.badRequest(
          'The project does not match the task project',
          undefined,
          'PROJECT_MISMATCH'
        );
      }
      projectId = Number(task.project_id);
    }
  }

  if (projectId) {
    const project = await repository.findProject(projectId);
    if (!project || project.archived_at) {
      throw ApiError.badRequest('Project not found or archived', undefined, 'INVALID_PROJECT');
    }
    if (!(await can(user, 'project:read:any'))) {
      const member = await repository.isProjectMember(user.id, projectId);
      if (!member) {
        throw ApiError.forbidden('You are not a member of that project', 'PROJECT_ACCESS_DENIED');
      }
    }
  }

  return { task, projectId };
}

async function findEntryOrThrow(id) {
  const entry = await repository.findEntry(id);
  if (!entry) throw ApiError.notFound('Time entry', 'ENTRY_NOT_FOUND');
  return entry;
}

async function findTimesheetOrThrow(id) {
  const sheet = await repository.findTimesheet(id);
  if (!sheet) throw ApiError.notFound('Timesheet', 'TIMESHEET_NOT_FOUND');
  return sheet;
}

async function assertTimesheetOpen(entry) {
  if (!entry.timesheet_id) return;
  const sheet = await repository.findTimesheet(entry.timesheet_id);
  if (sheet && ['submitted', 'approved'].includes(sheet.status)) {
    throw ApiError.conflict(
      'This timesheet has been submitted and can no longer be edited',
      'TIMESHEET_LOCKED'
    );
  }
}

function mapWriteError(error) {
  if (error.code === 'TIMESHEET_LOCKED') {
    return ApiError.conflict('This timesheet is locked', 'TIMESHEET_LOCKED');
  }
  if (/UNIQUE constraint failed: time_entries\.user_id/.test(error.message || '')) {
    return ApiError.conflict('A timer is already running', 'TIMER_ALREADY_RUNNING');
  }
  return error;
}

// ── timers and entries ──────────────────────────────────────────────────────

async function getRunning(user) {
  return toEntry(await repository.findRunning(user.id));
}

async function startTimer(user, body) {
  const running = await repository.findRunning(user.id);
  if (running) {
    throw ApiError.conflict('Stop the running timer first', 'TIMER_ALREADY_RUNNING');
  }

  const { projectId } = await resolveTaskProject(user, body);
  const entryDate = today();
  const weekStart = weekStartOf(entryDate);

  let id;
  try {
    id = await repository.createEntryForWeek(
      {
        user_id: user.id,
        task_id: body.task_id ?? null,
        project_id: projectId,
        entry_date: entryDate,
        started_at: new Date().toISOString(),
        description: body.description ?? null,
        billable: body.billable ? 1 : 0,
      },
      weekStart,
      weekEndOf(entryDate)
    );
  } catch (error) {
    throw mapWriteError(error);
  }

  await audit.record({
    userId: user.id,
    taskId: body.task_id ?? null,
    action: audit.ACTIONS.TIME_ENTRY_CREATED,
    description: `Started a timer${body.task_id ? ` on task #${body.task_id}` : ''}`,
  });

  return toEntry(await repository.findEntry(id));
}

async function stopTimer(user) {
  const running = await repository.findRunning(user.id);
  if (!running) throw ApiError.notFound('Running timer', 'NO_RUNNING_TIMER');

  const startedAt = new Date(running.started_at);
  const endedAt = new Date();
  const elapsedMinutes = Math.round((endedAt.getTime() - startedAt.getTime()) / 60000);
  const minutes = Math.min(1440, Math.max(1, elapsedMinutes));

  const changed = await repository.stopTimer(
    user.id,
    running.id,
    endedAt.toISOString(),
    minutes
  );
  if (!changed) {
    throw ApiError.conflict('The timer was already stopped', 'TIMER_ALREADY_STOPPED');
  }

  await audit.record({
    userId: user.id,
    taskId: running.task_id ?? null,
    action: audit.ACTIONS.TIME_ENTRY_UPDATED,
    description: `Stopped a timer after ${minutes} minute${minutes === 1 ? '' : 's'}`,
  });

  return toEntry(await repository.findEntry(running.id));
}

async function createEntry(user, body) {
  const entryDate = body.entry_date || today();
  if (entryDate > today()) {
    throw ApiError.badRequest('Time cannot be logged for a future date', undefined, 'FUTURE_ENTRY');
  }

  const { projectId } = await resolveTaskProject(user, body);

  let id;
  try {
    id = await repository.createEntryForWeek(
      {
        user_id: user.id,
        task_id: body.task_id ?? null,
        project_id: projectId,
        entry_date: entryDate,
        minutes: body.minutes,
        description: body.description ?? null,
        billable: body.billable ? 1 : 0,
      },
      weekStartOf(entryDate),
      weekEndOf(entryDate)
    );
  } catch (error) {
    throw mapWriteError(error);
  }

  await audit.record({
    userId: user.id,
    taskId: body.task_id ?? null,
    action: audit.ACTIONS.TIME_ENTRY_CREATED,
    description: `Logged ${body.minutes} minutes on ${entryDate}`,
  });

  return toEntry(await repository.findEntry(id));
}

async function getEntry(user, id) {
  const entry = await findEntryOrThrow(id);
  await assertReadAccess(user, entry.user_id);
  return toEntry(entry);
}

async function listEntries(user, query) {
  const canReadAny = await can(user, 'time:read:any');
  let userId = query.user_id ? Number(query.user_id) : null;

  if (!canReadAny) {
    if (userId && userId !== Number(user.id)) {
      throw ApiError.forbidden('You can only access your own time records', 'TIME_ACCESS_DENIED');
    }
    userId = user.id;
  }

  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(query.limit) || 50));
  const { rows, total } = await repository.listEntries({
    userId,
    taskId: query.task_id,
    projectId: query.project_id,
    from: query.from,
    to: query.to,
    status: query.status,
    billable: query.billable === undefined ? undefined : query.billable === 'true' || query.billable === '1',
    limit,
    offset: (page - 1) * limit,
  });

  return {
    entries: rows.map(toEntry),
    total,
    page,
    limit,
  };
}

async function updateEntry(user, id, patch) {
  const entry = await findEntryOrThrow(id);
  if (Number(entry.user_id) !== Number(user.id)) {
    throw ApiError.forbidden('You can only edit your own time entries', 'ENTRY_ACCESS_DENIED');
  }
  await assertTimesheetOpen(entry);

  const changes = { ...patch };
  if (patch.task_id !== undefined || patch.project_id !== undefined) {
    const resolved = await resolveTaskProject(user, {
      task_id: patch.task_id !== undefined ? patch.task_id : entry.task_id,
      project_id: patch.project_id !== undefined ? patch.project_id : entry.project_id,
    });
    changes.project_id = resolved.projectId;
  }

  const affected = await repository.updateEntry(id, changes);
  if (!affected) throw ApiError.notFound('Time entry', 'ENTRY_NOT_FOUND');

  const bits = [];
  if (patch.minutes !== undefined) bits.push(`minutes ${entry.minutes} → ${patch.minutes}`);
  if (patch.description !== undefined) bits.push('description updated');
  if (patch.billable !== undefined) bits.push(`billable ${patch.billable ? 'yes' : 'no'}`);

  await audit.record({
    userId: user.id,
    taskId: entry.task_id ?? null,
    action: audit.ACTIONS.TIME_ENTRY_UPDATED,
    description: `Updated time entry #${id}${bits.length ? ` (${bits.join(', ')})` : ''}`,
  });

  return toEntry(await repository.findEntry(id));
}

async function deleteEntry(user, id) {
  const entry = await findEntryOrThrow(id);
  if (Number(entry.user_id) !== Number(user.id)) {
    throw ApiError.forbidden('You can only delete your own time entries', 'ENTRY_ACCESS_DENIED');
  }
  await assertTimesheetOpen(entry);

  await repository.deleteEntry(id);
  await audit.record({
    userId: user.id,
    taskId: entry.task_id ?? null,
    action: audit.ACTIONS.TIME_ENTRY_DELETED,
    description: `Deleted time entry #${id} (${entry.minutes} minutes on ${entry.entry_date})`,
  });

  return { id: Number(id), deleted: true };
}

// ── timesheets ──────────────────────────────────────────────────────────────

async function getTimesheet(user, id) {
  const sheet = await findTimesheetOrThrow(id);
  await assertReadAccess(user, sheet.user_id);
  const entries = await repository.listTimesheetEntries(id);
  return toTimesheet(sheet, entries);
}

async function listTimesheets(user, query) {
  const canReadAny = await can(user, 'time:read:any');
  let userId = query.user_id ? Number(query.user_id) : null;

  if (!canReadAny) {
    if (userId && userId !== Number(user.id)) {
      throw ApiError.forbidden('You can only access your own timesheets', 'TIME_ACCESS_DENIED');
    }
    userId = user.id;
  }

  let from = query.from;
  let to = query.to;
  if (query.week_start) {
    from = query.week_start;
    to = query.week_start;
  }

  let month = null;
  if (query.month) {
    const bounds = monthBounds(query.month);
    from = bounds.from;
    to = bounds.to;
    month = { month: query.month, ...bounds };
  }

  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(query.limit) || 50));
  const { rows, total } = await repository.listTimesheets({
    userId,
    status: query.status,
    weekStart: query.week_start,
    from,
    to,
    limit,
    offset: (page - 1) * limit,
  });

  const result = {
    timesheets: rows.map((row) => toTimesheet(row)),
    total,
    page,
    limit,
  };

  if (month) {
    const totals = await repository.monthTotals(userId, month.from, month.to);
    result.month = {
      ...month,
      totalMinutes: Number(totals.total_minutes || 0),
      totalHours: round(Number(totals.total_minutes || 0) / HOUR),
      entryCount: Number(totals.entry_count || 0),
      daysLogged: Number(totals.days_logged || 0),
      weeksLogged: Number(totals.weeks_logged || 0),
    };
  }

  return result;
}

async function createTimesheet(user, body) {
  const weekStart = weekStartOf(body.week_start || today());
  const weekEnd = weekEndOf(weekStart);
  const existing = await repository.findTimesheetByUserWeek(user.id, weekStart);
  if (existing) {
    const entries = await repository.listTimesheetEntries(existing.id);
    return { created: false, timesheet: toTimesheet(existing, entries) };
  }

  const id = await repository.createTimesheet({ userId: user.id, weekStart, weekEnd });
  const sheet = await repository.findTimesheet(id);
  return { created: true, timesheet: toTimesheet(sheet, []) };
}

async function submitTimesheet(user, id) {
  const sheet = await findTimesheetOrThrow(id);
  if (Number(sheet.user_id) !== Number(user.id)) {
    throw ApiError.forbidden('You can only submit your own timesheet', 'TIMESHEET_ACCESS_DENIED');
  }
  if (!['draft', 'rejected'].includes(sheet.status)) {
    throw ApiError.conflict(
      `A ${sheet.status} timesheet cannot be submitted`,
      'INVALID_TIMESHEET_STATE'
    );
  }
  const entries = await repository.listTimesheetEntries(id);
  if (!entries.length) {
    throw ApiError.badRequest('Log at least one entry before submitting', undefined, 'EMPTY_TIMESHEET');
  }
  if (entries.some((entry) => entry.started_at && !entry.ended_at && entry.minutes === null)) {
    throw ApiError.badRequest('Stop the running timer before submitting', undefined, 'RUNNING_TIMER');
  }

  const changed = await repository.submitTimesheet(id);
  if (!changed) {
    throw ApiError.conflict('The timesheet state changed, reload and retry', 'INVALID_TIMESHEET_STATE');
  }

  await audit.record({
    userId: user.id,
    action: audit.ACTIONS.TIMESHEET_SUBMITTED,
    description: `Submitted timesheet for ${sheet.week_start} (${round(Number(sheet.total_minutes || 0) / HOUR)} hours)`,
  });

  return getTimesheet(user, id);
}

async function reviewTimesheet(user, id, action, body = {}) {
  if (!(await can(user, 'time:approve'))) {
    throw ApiError.forbidden('Missing permission: time:approve', 'PERMISSION_DENIED');
  }

  const sheet = await findTimesheetOrThrow(id);
  if (Number(sheet.user_id) === Number(user.id)) {
    throw ApiError.forbidden('You cannot review your own timesheet', 'SELF_APPROVAL_NOT_ALLOWED');
  }
  if (sheet.status !== 'submitted') {
    throw ApiError.conflict(
      `Only submitted timesheets can be reviewed (current: ${sheet.status})`,
      'INVALID_TIMESHEET_STATE'
    );
  }

  const status = action === 'approve' ? 'approved' : 'rejected';
  const changed = await repository.reviewTimesheet(id, status, user.id, body.comment ?? null);
  if (!changed) {
    throw ApiError.conflict('The timesheet state changed, reload and retry', 'INVALID_TIMESHEET_STATE');
  }

  await audit.record({
    userId: user.id,
    action: status === 'approved' ? audit.ACTIONS.TIMESHEET_APPROVED : audit.ACTIONS.TIMESHEET_REJECTED,
    description: `${status === 'approved' ? 'Approved' : 'Rejected'} timesheet #${id} for ${sheet.week_start}`
      + (body.comment ? ` — ${body.comment}` : ''),
  });

  return getTimesheet(user, id);
}

// ── workload ────────────────────────────────────────────────────────────────

/**
 * Spread a task's estimate across its working-day window, then return the
 * portion that falls inside the requested week. Undated tasks are treated as
 * work for the selected week.
 */
function allocateTask(task, weekStart, weekEnd) {
  const estimate = Number(task.estimated_hours || 0);
  if (!estimate) return { total: 0, days: {} };

  let start = task.start_date || weekStart;
  let due = task.due_date || weekEnd;
  if (start > due) [start, due] = [due, start];

  const totalWorkingDays = workingDaysBetween(start, due);
  if (!totalWorkingDays) {
    if (due >= weekStart && due <= weekEnd) {
      return { total: estimate, days: { [due]: estimate } };
    }
    return { total: 0, days: {} };
  }

  const overlapStart = maxDay(start, weekStart);
  const overlapEnd = minDay(due, weekEnd);
  if (overlapStart > overlapEnd) return { total: 0, days: {} };

  const perDay = estimate / totalWorkingDays;
  const days = {};
  let total = 0;
  for (const day of eachDay(overlapStart, overlapEnd)) {
    if (isWeekend(day)) continue;
    days[day] = (days[day] || 0) + perDay;
    total += perDay;
  }
  return { total, days };
}

function buildUserWorkload(userRow, tasks, minutes, dayMinutes, weekStart, weekEnd) {
  const weekDays = eachDay(weekStart, weekEnd);
  const estimatedByDay = Object.fromEntries(weekDays.map((day) => [day, 0]));
  let estimated = 0;

  const taskRows = tasks.map((task) => {
    const allocation = allocateTask(task, weekStart, weekEnd);
    estimated += allocation.total;
    for (const [day, value] of Object.entries(allocation.days)) {
      if (day in estimatedByDay) estimatedByDay[day] += value;
    }
    return {
      id: Number(task.id),
      title: task.title,
      status: task.status,
      priority: task.priority,
      projectId: task.project_id ? Number(task.project_id) : null,
      projectName: task.project_name || null,
      estimatedHours: task.estimated_hours === null ? null : Number(task.estimated_hours),
      allocatedHours: round(allocation.total),
      startDate: task.start_date || null,
      dueDate: task.due_date || null,
      overdue: Boolean(task.due_date && task.due_date < today()),
    };
  });

  const capacity = Number(userRow.capacity_hours_per_week || 40);
  const actualMinutes = Number(minutes || 0);
  const actual = actualMinutes / HOUR;
  const available = capacity - estimated;

  return {
    userId: Number(userRow.id),
    name: userRow.name,
    email: userRow.email,
    role: userRow.role,
    departmentId: userRow.department_id ? Number(userRow.department_id) : null,
    departmentName: userRow.department_name || null,
    assignedTasks: tasks.length,
    pendingTasks: tasks.filter((task) => ['backlog', 'todo'].includes(task.status)).length,
    overdueTasks: tasks.filter((task) => task.due_date && task.due_date < today()).length,
    highPriorityTasks: tasks.filter((task) => ['critical', 'high'].includes(task.priority)).length,
    estimatedHours: round(estimated),
    actualHours: round(actual),
    capacityHours: round(capacity),
    availableHours: round(available),
    utilizationPercent: capacity > 0 ? round((estimated / capacity) * 100, 1) : 0,
    actualUtilizationPercent: capacity > 0 ? round((actual / capacity) * 100, 1) : 0,
    overloaded: estimated > capacity,
    overByHours: estimated > capacity ? round(estimated - capacity) : 0,
    week: weekDays.map((day) => ({
      date: day,
      weekday: WEEKDAY_LABELS[dayOfWeek(day)],
      weekend: isWeekend(day),
      estimatedHours: round(estimatedByDay[day]),
      actualHours: round(Number(dayMinutes[day] || 0) / HOUR),
    })),
    tasks: taskRows,
  };
}

async function workload(user, query = {}) {
  const canReadAny = await can(user, 'time:read:any');
  let requestedUserId = query.user_id ? Number(query.user_id) : null;
  if (!canReadAny) {
    if (requestedUserId && requestedUserId !== Number(user.id)) {
      throw ApiError.forbidden('You can only view your own workload', 'TIME_ACCESS_DENIED');
    }
    requestedUserId = Number(user.id);
  }

  const weekStart = weekStartOf(query.week_start || today());
  const weekEnd = weekEndOf(weekStart);

  const users = await repository.listActiveUsers({
    departmentId: query.department_id,
    teamId: query.team_id,
    projectId: query.project_id,
    userId: requestedUserId,
  });
  const userIds = users.map((row) => Number(row.id));

  const [tasks, minutesRows, dayRows] = await Promise.all([
    repository.listOpenTasks(userIds),
    repository.minutesByUser(weekStart, weekEnd, userIds),
    repository.minutesByUserDay(weekStart, weekEnd, userIds),
  ]);

  const minutesByUser = new Map(minutesRows.map((row) => [Number(row.user_id), Number(row.minutes)]));
  const dayMinutesByUser = new Map();
  for (const row of dayRows) {
    const key = Number(row.user_id);
    if (!dayMinutesByUser.has(key)) dayMinutesByUser.set(key, {});
    dayMinutesByUser.get(key)[row.entry_date] = Number(row.minutes);
  }
  const tasksByUser = new Map();
  for (const task of tasks) {
    const key = Number(task.assigned_to);
    if (!tasksByUser.has(key)) tasksByUser.set(key, []);
    tasksByUser.get(key).push(task);
  }

  const rows = users.map((userRow) => buildUserWorkload(
    userRow,
    tasksByUser.get(Number(userRow.id)) || [],
    minutesByUser.get(Number(userRow.id)) || 0,
    dayMinutesByUser.get(Number(userRow.id)) || {},
    weekStart,
    weekEnd
  ));

  const summary = {
    users: rows.length,
    capacityHours: round(rows.reduce((sum, row) => sum + row.capacityHours, 0)),
    estimatedHours: round(rows.reduce((sum, row) => sum + row.estimatedHours, 0)),
    actualHours: round(rows.reduce((sum, row) => sum + row.actualHours, 0)),
    overloadedUsers: rows.filter((row) => row.overloaded).length,
    availableHours: round(rows.reduce((sum, row) => sum + row.availableHours, 0)),
  };

  return {
    weekStart,
    weekEnd,
    scope: {
      selfOnly: !canReadAny,
      departmentId: query.department_id ? Number(query.department_id) : null,
      teamId: query.team_id ? Number(query.team_id) : null,
      projectId: query.project_id ? Number(query.project_id) : null,
      userId: requestedUserId,
    },
    summary,
    users: rows,
  };
}

// ── reports ─────────────────────────────────────────────────────────────────

function normaliseRange(from, to) {
  const defaultFrom = `${today().slice(0, 7)}-01`;
  const start = from || defaultFrom;
  const end = to || today();
  if (start > end) {
    throw ApiError.badRequest('The start date must be before the end date', undefined, 'INVALID_DATE_RANGE');
  }
  return { from: start, to: end };
}

async function reportScope(user, query = {}) {
  const canReadAny = await can(user, 'time:read:any');
  let requestedUserId = query.user_id ? Number(query.user_id) : null;

  if (!canReadAny) {
    if (requestedUserId && requestedUserId !== Number(user.id)) {
      throw ApiError.forbidden('You can only view your own reports', 'TIME_ACCESS_DENIED');
    }
    requestedUserId = Number(user.id);
  }

  const users = await repository.listActiveUsers({
    userId: requestedUserId,
    departmentId: query.department_id,
    teamId: query.team_id,
    projectId: query.project_id,
  });

  return { users, canReadAny, requestedUserId };
}

async function estimatedVsActual(user, query = {}) {
  const { from, to } = normaliseRange(query.from, query.to);
  const { users } = await reportScope(user, query);
  const userIds = users.map((row) => Number(row.id));

  const [estimatedRows, actualRows] = await Promise.all([
    repository.estimatedHoursByUser(from, to, userIds),
    repository.minutesByUser(from, to, userIds),
  ]);

  const estimatedByUser = new Map(
    estimatedRows.map((row) => [Number(row.user_id), Number(row.estimated_hours)])
  );
  const actualByUser = new Map(
    actualRows.map((row) => [Number(row.user_id), Number(row.minutes)])
  );

  const rows = users.map((userRow) => {
    const estimated = estimatedByUser.get(Number(userRow.id)) || 0;
    const actualMinutes = actualByUser.get(Number(userRow.id)) || 0;
    const actual = actualMinutes / HOUR;
    return {
      userId: Number(userRow.id),
      name: userRow.name,
      role: userRow.role,
      departmentName: userRow.department_name || null,
      estimatedHours: round(estimated),
      actualHours: round(actual),
      varianceHours: round(estimated - actual),
      completionPercent: estimated > 0 ? round((actual / estimated) * 100, 1) : null,
    };
  });

  const totalEstimated = rows.reduce((sum, row) => sum + row.estimatedHours, 0);
  const totalActual = rows.reduce((sum, row) => sum + row.actualHours, 0);

  return {
    from,
    to,
    rows,
    totals: {
      estimatedHours: round(totalEstimated),
      actualHours: round(totalActual),
      varianceHours: round(totalEstimated - totalActual),
      completionPercent: totalEstimated > 0 ? round((totalActual / totalEstimated) * 100, 1) : null,
    },
  };
}

async function utilizationReport(user, query = {}) {
  const { from, to } = normaliseRange(query.from, query.to);
  const { users } = await reportScope(user, query);
  const userIds = users.map((row) => Number(row.id));

  const [actualRows, estimatedRows] = await Promise.all([
    repository.minutesByUser(from, to, userIds),
    repository.estimatedHoursByUser(from, to, userIds),
  ]);

  const weeks = Math.max(1, Math.ceil(((Date.parse(to) - Date.parse(from)) + DAY_MS) / (7 * DAY_MS)));
  const actualByUser = new Map(actualRows.map((row) => [Number(row.user_id), Number(row.minutes)]));
  const estimatedByUser = new Map(
    estimatedRows.map((row) => [Number(row.user_id), Number(row.estimated_hours)])
  );

  const rows = users.map((userRow) => {
    const capacity = Number(userRow.capacity_hours_per_week || 40) * weeks;
    const actual = (actualByUser.get(Number(userRow.id)) || 0) / HOUR;
    const estimated = estimatedByUser.get(Number(userRow.id)) || 0;
    return {
      userId: Number(userRow.id),
      name: userRow.name,
      role: userRow.role,
      capacityHours: round(capacity),
      actualHours: round(actual),
      estimatedHours: round(estimated),
      actualUtilizationPercent: capacity > 0 ? round((actual / capacity) * 100, 1) : 0,
      estimatedUtilizationPercent: capacity > 0 ? round((estimated / capacity) * 100, 1) : 0,
      overloaded: estimated > capacity,
    };
  });

  const totalCapacity = rows.reduce((sum, row) => sum + row.capacityHours, 0);
  const totalActual = rows.reduce((sum, row) => sum + row.actualHours, 0);

  return {
    from,
    to,
    weeks,
    rows,
    totals: {
      capacityHours: round(totalCapacity),
      actualHours: round(totalActual),
      utilizationPercent: totalCapacity > 0 ? round((totalActual / totalCapacity) * 100, 1) : 0,
      overloadedUsers: rows.filter((row) => row.overloaded).length,
    },
  };
}

async function timeByProject(user, query = {}) {
  const { from, to } = normaliseRange(query.from, query.to);
  const { canReadAny, requestedUserId } = await reportScope(user, query);
  const userId = canReadAny ? requestedUserId : Number(user.id);

  const rows = await repository.timeByProject(from, to, {
    userId,
    projectId: query.project_id,
  });
  const totalMinutes = rows.reduce((sum, row) => sum + Number(row.minutes), 0);

  return {
    from,
    to,
    rows: rows.map((row) => ({
      projectId: row.project_id ? Number(row.project_id) : null,
      projectName: row.project_name,
      minutes: Number(row.minutes),
      hours: round(Number(row.minutes) / HOUR),
      entryCount: Number(row.entries),
      userCount: Number(row.users),
      sharePercent: totalMinutes > 0 ? round((Number(row.minutes) / totalMinutes) * 100, 1) : 0,
    })),
    totals: {
      minutes: totalMinutes,
      hours: round(totalMinutes / HOUR),
      projects: rows.length,
    },
  };
}

async function timeByTask(user, query = {}) {
  const { from, to } = normaliseRange(query.from, query.to);
  const { canReadAny, requestedUserId } = await reportScope(user, query);
  const userId = canReadAny ? requestedUserId : Number(user.id);

  const rows = await repository.timeByTask(from, to, {
    userId,
    projectId: query.project_id,
  });

  return {
    from,
    to,
    rows: rows.map((row) => {
      const minutes = Number(row.minutes);
      const estimated = row.estimated_hours === null ? null : Number(row.estimated_hours);
      return {
        taskId: row.task_id ? Number(row.task_id) : null,
        taskTitle: row.task_title,
        taskStatus: row.task_status || null,
        projectName: row.project_name,
        minutes,
        hours: round(minutes / HOUR),
        estimatedHours: estimated,
        varianceHours: estimated === null ? null : round(estimated - minutes / HOUR),
        entryCount: Number(row.entries),
      };
    }),
    totals: {
      minutes: rows.reduce((sum, row) => sum + Number(row.minutes), 0),
      tasks: rows.length,
    },
  };
}

async function weeklyTrends(user, query = {}) {
  const { users } = await reportScope(user, query);
  const userIds = users.map((row) => Number(row.id));
  const weekCount = Math.min(52, Math.max(1, Number(query.weeks) || 8));
  const currentWeek = weekStartOf(today());
  const firstWeek = addDays(currentWeek, -7 * (weekCount - 1));
  const lastWeekEnd = weekEndOf(currentWeek);

  const [actualRows, estimatedRows] = await Promise.all([
    repository.minutesByWeek(firstWeek, lastWeekEnd, userIds),
    repository.estimatedHoursByWeek(firstWeek, lastWeekEnd, userIds),
  ]);

  const actualByWeek = new Map();
  for (const row of actualRows) {
    actualByWeek.set(row.week_start, (actualByWeek.get(row.week_start) || 0) + Number(row.minutes));
  }
  const estimatedByWeek = new Map();
  for (const row of estimatedRows) {
    estimatedByWeek.set(row.week_start, (estimatedByWeek.get(row.week_start) || 0) + Number(row.estimated_hours));
  }

  const totalCapacity = users.reduce(
    (sum, row) => sum + Number(row.capacity_hours_per_week || 40),
    0
  );

  const weeks = [];
  for (let index = 0; index < weekCount; index += 1) {
    const start = addDays(firstWeek, index * 7);
    const end = addDays(start, 6);
    const actual = (actualByWeek.get(start) || 0) / HOUR;
    const estimated = estimatedByWeek.get(start) || 0;
    weeks.push({
      weekStart: start,
      weekEnd: end,
      actualHours: round(actual),
      estimatedHours: round(estimated),
      capacityHours: round(totalCapacity),
      utilizationPercent: totalCapacity > 0 ? round((actual / totalCapacity) * 100, 1) : 0,
    });
  }

  return {
    weeks,
    totals: {
      actualHours: round(weeks.reduce((sum, week) => sum + week.actualHours, 0)),
      estimatedHours: round(weeks.reduce((sum, week) => sum + week.estimatedHours, 0)),
      capacityHours: round(totalCapacity * weekCount),
    },
  };
}

module.exports = {
  today,
  weekStartOf,
  weekEndOf,
  monthBounds,
  toEntry,
  toTimesheet,
  getRunning,
  startTimer,
  stopTimer,
  createEntry,
  getEntry,
  listEntries,
  updateEntry,
  deleteEntry,
  getTimesheet,
  listTimesheets,
  createTimesheet,
  submitTimesheet,
  reviewTimesheet,
  workload,
  estimatedVsActual,
  utilizationReport,
  timeByProject,
  timeByTask,
  weeklyTrends,
  _internals: { allocateTask, buildUserWorkload, workingDaysBetween },
};
