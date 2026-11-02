-- ============================================================================
-- TaskFlow Pro — Phase 2: reporting views
-- ============================================================================
-- Derived values (progress, workload, timesheet totals) are exposed as views
-- rather than stored columns. A stored percentage is denormalised data that
-- drifts the moment a task changes; a view is always correct and is fast with
-- the Phase 2 indexes.
--
-- Progress calculation (documented in DATABASE_SCHEMA.md):
--   * only leaf tasks are counted (a parent with subtasks is excluded, so work
--     is never counted twice);
--   * archived tasks and cancelled tasks are excluded from both numerator and
--     denominator;
--   * progress_percent = completed / (all non-cancelled leaf tasks) * 100.
-- ============================================================================

CREATE VIEW IF NOT EXISTS v_project_progress AS
SELECT
  p.id                                                        AS project_id,
  p.name                                                      AS project_name,
  p.status                                                    AS project_status,
  COUNT(t.id)                                                 AS total_tasks,
  SUM(CASE WHEN t.status IN ('completed','done') THEN 1 ELSE 0 END)    AS completed_tasks,
  SUM(CASE WHEN t.status NOT IN ('completed','done','cancelled','backlog')
           THEN 1 ELSE 0 END)                                 AS active_tasks,
  SUM(CASE WHEN t.status = 'blocked' THEN 1 ELSE 0 END)       AS blocked_tasks,
  SUM(CASE WHEN t.status NOT IN ('completed','done','cancelled')
             AND t.due_date IS NOT NULL
             AND t.due_date < date('now') THEN 1 ELSE 0 END)  AS overdue_tasks,
  COALESCE(SUM(t.estimated_hours), 0)                         AS estimated_hours,
  COALESCE(ROUND(
    100.0 * SUM(CASE WHEN t.status IN ('completed','done') THEN 1 ELSE 0 END)
          / NULLIF(SUM(CASE WHEN t.status <> 'cancelled' THEN 1 ELSE 0 END), 0)
  , 2), 0)                                                    AS progress_percent
FROM projects p
LEFT JOIN tasks t
  ON t.project_id = p.id
 AND t.archived_at IS NULL
 AND NOT EXISTS (SELECT 1 FROM tasks child WHERE child.parent_task_id = t.id)
GROUP BY p.id;

CREATE VIEW IF NOT EXISTS v_employee_workload AS
SELECT
  u.id                                                        AS user_id,
  u.name                                                      AS user_name,
  u.role,
  u.department_id,
  u.capacity_hours_per_week,
  COUNT(t.id)                                                 AS open_tasks,
  COALESCE(SUM(t.estimated_hours), 0)                         AS estimated_hours,
  SUM(CASE WHEN t.due_date IS NOT NULL AND t.due_date < date('now')
           THEN 1 ELSE 0 END)                                 AS overdue_tasks,
  SUM(CASE WHEN t.priority IN ('high','critical')
           THEN 1 ELSE 0 END)                                 AS high_priority_tasks
FROM users u
LEFT JOIN tasks t
  ON t.assigned_to = u.id
 AND t.status NOT IN ('completed','done','cancelled')
 AND t.archived_at IS NULL
WHERE u.is_active = 1
GROUP BY u.id;

CREATE VIEW IF NOT EXISTS v_timesheet_summary AS
SELECT
  ts.id,
  ts.user_id,
  u.name                                                      AS user_name,
  ts.week_start,
  ts.week_end,
  ts.status,
  COUNT(te.id)                                                AS entry_count,
  COALESCE(SUM(te.minutes), 0)                                AS total_minutes,
  ROUND(COALESCE(SUM(te.minutes), 0) / 60.0, 2)               AS total_hours
FROM timesheets ts
JOIN users u            ON u.id = ts.user_id
LEFT JOIN time_entries te ON te.timesheet_id = ts.id
GROUP BY ts.id;

CREATE VIEW IF NOT EXISTS v_task_dependency_status AS
SELECT
  d.id,
  d.task_id,
  d.depends_on_task_id,
  d.dependency_type,
  d.is_mandatory,
  d.waived_at,
  dep.title                                                   AS prerequisite_title,
  dep.status                                                  AS prerequisite_status,
  CASE WHEN dep.status IN ('completed','done','cancelled') THEN 0 ELSE 1 END
                                                              AS is_blocking
FROM task_dependencies d
JOIN tasks dep ON dep.id = d.depends_on_task_id;

CREATE VIEW IF NOT EXISTS v_project_members_detail AS
SELECT
  pm.id,
  pm.project_id,
  p.name                                                      AS project_name,
  pm.user_id,
  u.name                                                      AS user_name,
  u.email,
  u.role                                                      AS system_role,
  pm.project_role,
  u.is_active,
  pm.joined_at
FROM project_members pm
JOIN projects p ON p.id = pm.project_id
JOIN users u    ON u.id = pm.user_id;
