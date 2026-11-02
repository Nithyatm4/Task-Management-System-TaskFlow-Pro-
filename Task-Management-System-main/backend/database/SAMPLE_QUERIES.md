# TaskFlow Pro — Sample SQL queries

Every query below runs against the Phase 2 schema on SQLite 3.51.2. `?`
placeholders are bound by the repository layer — never interpolate user input.

---

## 1. Organization dashboard

```sql
SELECT
  (SELECT COUNT(*) FROM projects WHERE status NOT IN ('archived','cancelled')) AS total_projects,
  (SELECT COUNT(*) FROM projects WHERE status = 'active')                      AS active_projects,
  (SELECT COUNT(*) FROM projects WHERE status = 'completed')                   AS completed_projects,
  (SELECT COUNT(*) FROM projects
    WHERE status NOT IN ('completed','archived','cancelled')
      AND end_date IS NOT NULL AND end_date < date('now'))                     AS delayed_projects,
  (SELECT COUNT(*) FROM tasks WHERE archived_at IS NULL)                       AS total_tasks,
  (SELECT COUNT(*) FROM tasks
    WHERE status NOT IN ('completed','done','cancelled') AND archived_at IS NULL) AS pending_tasks,
  (SELECT COUNT(*) FROM tasks
    WHERE status NOT IN ('completed','done','cancelled')
      AND due_date IS NOT NULL AND due_date < date('now'))                     AS overdue_tasks;
```

## 2. Project overview (manager + derived progress)

```sql
SELECT p.id,
       p.name,
       p.status,
       p.priority,
       p.start_date,
       p.end_date,
       u.name              AS manager,
       pp.total_tasks,
       pp.completed_tasks,
       pp.overdue_tasks,
       pp.progress_percent
  FROM projects p
  JOIN users u                ON u.id = p.manager_id
  LEFT JOIN v_project_progress pp ON pp.project_id = p.id
 ORDER BY CASE p.status
            WHEN 'active'   THEN 1
            WHEN 'planning' THEN 2
            WHEN 'on_hold'  THEN 3
            ELSE 4
          END,
          p.end_date;
```

## 3. Task list with assignee and tags (project view)

```sql
SELECT t.id,
       t.title,
       t.status,
       t.priority,
       t.due_date,
       t.estimated_hours,
       u.name AS assignee,
       GROUP_CONCAT(tg.name, ', ') AS tags
  FROM tasks t
  LEFT JOIN users u       ON u.id = t.assigned_to
  LEFT JOIN task_tags tt  ON tt.task_id = t.id
  LEFT JOIN tags tg       ON tg.id = tt.tag_id
 WHERE t.project_id = ?
   AND t.archived_at IS NULL
 GROUP BY t.id
 ORDER BY CASE t.priority
            WHEN 'critical' THEN 1
            WHEN 'high'     THEN 2
            WHEN 'medium'   THEN 3
            ELSE 4
          END,
          t.due_date IS NULL,
          t.due_date,
          t.id;
```

## 4. "My work" — filtered, paginated

```sql
SELECT t.id, t.title, t.status, t.priority, t.due_date, p.name AS project
  FROM tasks t
  LEFT JOIN projects p ON p.id = t.project_id
 WHERE t.assigned_to = ?
   AND t.archived_at IS NULL
   AND (? IS NULL OR t.status = ?)
   AND (? IS NULL OR t.priority = ?)
 ORDER BY t.due_date IS NULL, t.due_date, t.id
 LIMIT ? OFFSET ?;
```

The repository builds the optional predicates dynamically from a fixed allow-list;
the two `? IS NULL OR col = ?` pairs above are the readable form.

## 5. Overdue work by project

```sql
SELECT p.name AS project,
       COUNT(*) AS overdue_tasks,
       MIN(t.due_date) AS oldest_due
  FROM tasks t
  JOIN projects p ON p.id = t.project_id
 WHERE t.status NOT IN ('completed','done','cancelled')
   AND t.due_date IS NOT NULL
   AND t.due_date < date('now')
 GROUP BY p.id
 ORDER BY overdue_tasks DESC;
```

## 6. Subtask rollup for a parent task

```sql
SELECT parent.id,
       parent.title,
       COUNT(child.id)                                                   AS subtasks,
       SUM(CASE WHEN child.status IN ('completed','done') THEN 1 ELSE 0 END) AS completed,
       ROUND(
         100.0 * SUM(CASE WHEN child.status IN ('completed','done') THEN 1 ELSE 0 END)
               / NULLIF(COUNT(child.id), 0), 2)                          AS percent
  FROM tasks parent
  JOIN tasks child ON child.parent_task_id = parent.id
 WHERE parent.id = ?
 GROUP BY parent.id;
```

## 7. Blocked tasks and their prerequisites

```sql
SELECT t.id,
       t.title,
       t.project_id,
       v.prerequisite_title,
       v.prerequisite_status
  FROM tasks t
  JOIN v_task_dependency_status v ON v.task_id = t.id
 WHERE t.status NOT IN ('completed','done','cancelled')
   AND v.is_blocking = 1
 ORDER BY t.due_date;
```

## 8. Dependency reachability (the cycle check, readable form)

```sql
WITH RECURSIVE reachable(id) AS (
  SELECT depends_on_task_id
    FROM task_dependencies
   WHERE task_id = ?
  UNION
  SELECT d.depends_on_task_id
    FROM task_dependencies d
    JOIN reachable r ON d.task_id = r.id
)
SELECT id FROM reachable WHERE id = ?;   -- non-empty ⇒ adding the edge would cycle
```

## 9. Workload and overload detection

```sql
SELECT user_name,
       role,
       open_tasks,
       estimated_hours,
       capacity_hours_per_week,
       ROUND(estimated_hours - capacity_hours_per_week, 2) AS over_capacity_hours,
       overdue_tasks,
       high_priority_tasks
  FROM v_employee_workload
 WHERE estimated_hours > capacity_hours_per_week
 ORDER BY over_capacity_hours DESC;
```

Ranked version:

```sql
SELECT user_name,
       estimated_hours,
       RANK() OVER (ORDER BY estimated_hours DESC) AS workload_rank
  FROM v_employee_workload;
```

## 10. Time spent per project (approved only)

```sql
SELECT p.name AS project,
       ROUND(SUM(te.minutes) / 60.0, 2) AS hours,
       COUNT(DISTINCT te.user_id)       AS contributors
  FROM time_entries te
  JOIN projects p ON p.id = te.project_id
 WHERE te.status = 'approved'
   AND te.entry_date BETWEEN ? AND ?
 GROUP BY p.id
 ORDER BY hours DESC;
```

## 11. Timesheet detail with entries

```sql
SELECT ts.id,
       ts.week_start,
       ts.week_end,
       ts.status,
       ROUND(COALESCE(SUM(te.minutes), 0) / 60.0, 2) AS hours
  FROM timesheets ts
  LEFT JOIN time_entries te ON te.timesheet_id = ts.id
 WHERE ts.user_id = ?
 GROUP BY ts.id
 ORDER BY ts.week_start DESC;

SELECT te.entry_date,
       t.title AS task,
       te.description,
       te.minutes,
       te.status
  FROM time_entries te
  LEFT JOIN tasks t ON t.id = te.task_id
 WHERE te.timesheet_id = ?
 ORDER BY te.entry_date, te.id;
```

## 12. Approval queue for a reviewer

```sql
SELECT a.id,
       a.entity_type,
       a.entity_id,
       a.request_note,
       a.created_at,
       u.name AS requested_by
  FROM task_approvals a
  JOIN users u ON u.id = a.requested_by
 WHERE a.approver_id = ?
   AND a.status = 'pending'
 ORDER BY a.created_at;
```

## 13. Audit history for one entity

```sql
SELECT a.created_at,
       a.action,
       a.user_id,
       u.name AS actor,
       a.old_values,
       a.new_values,
       a.ip_address,
       a.request_id
  FROM audit_logs a
  LEFT JOIN users u ON u.id = a.user_id
 WHERE a.entity_type = ?
   AND a.entity_id = ?
 ORDER BY a.created_at DESC, a.id DESC;
```

## 14. User activity in a date range

```sql
SELECT a.action,
       COUNT(*) AS occurrences,
       MIN(a.created_at) AS first_seen,
       MAX(a.created_at) AS last_seen
  FROM audit_logs a
 WHERE a.user_id = ?
   AND a.created_at >= ?
   AND a.created_at <  ?
 GROUP BY a.action
 ORDER BY occurrences DESC;
```

## 15. Unread notifications and the inbox

```sql
SELECT COUNT(*) AS unread
  FROM notifications
 WHERE user_id = ? AND is_read = 0;

SELECT id, message, type, task_id, created_at
  FROM notifications
 WHERE user_id = ?
 ORDER BY created_at DESC, id DESC
 LIMIT ? OFFSET ?;

UPDATE notifications
   SET is_read = 1,
       read_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
 WHERE user_id = ? AND is_read = 0;
```

## 16. Department hierarchy (recursive)

```sql
WITH RECURSIVE tree(id, name, parent_id, depth) AS (
  SELECT id, name, parent_id, 0
    FROM departments
   WHERE parent_id IS NULL

  UNION ALL

  SELECT d.id, d.name, d.parent_id, tree.depth + 1
    FROM departments d
    JOIN tree ON d.parent_id = tree.id
   WHERE d.is_active = 1
)
SELECT depth, name, id
  FROM tree
 ORDER BY depth, name;
```

## 17. Project membership with roles

```sql
SELECT user_name,
       email,
       system_role,
       project_role,
       joined_at
  FROM v_project_members_detail
 WHERE project_id = ?
 ORDER BY CASE project_role
            WHEN 'manager' THEN 1
            WHEN 'lead'    THEN 2
            WHEN 'member'  THEN 3
            ELSE 4
          END,
          user_name;
```

## 18. Completion trend

```sql
SELECT strftime('%Y-%m', completed_at) AS month,
       COUNT(*) AS completed_tasks
  FROM tasks
 WHERE completed_at IS NOT NULL
   AND completed_at >= date('now', '-12 months')
 GROUP BY month
 ORDER BY month;
```

## 19. Employee completion quality (not raw counts)

```sql
SELECT u.name,
       COUNT(t.id)                                                        AS assigned,
       SUM(CASE WHEN t.status IN ('completed','done') THEN 1 ELSE 0 END)  AS completed,
       SUM(CASE WHEN t.status NOT IN ('completed','done','cancelled')
                 AND t.due_date IS NOT NULL AND t.due_date < date('now')
                THEN 1 ELSE 0 END)                                         AS overdue,
       ROUND(
         100.0 * SUM(CASE WHEN t.status IN ('completed','done') THEN 1 ELSE 0 END)
               / NULLIF(COUNT(t.id), 0), 1)                                AS completion_rate
  FROM users u
  LEFT JOIN tasks t ON t.assigned_to = u.id AND t.archived_at IS NULL
 WHERE u.is_active = 1
 GROUP BY u.id
 ORDER BY completion_rate DESC, assigned DESC;
```

## 20. Keyset pagination (large lists)

Offset pagination degrades on deep pages. Use the last seen `(created_at, id)`:

```sql
SELECT id, title, status, created_at
  FROM tasks
 WHERE (created_at < ? OR (created_at = ? AND id < ?))
 ORDER BY created_at DESC, id DESC
 LIMIT ?;
```

## 21. Tag search with case-insensitive match

```sql
SELECT t.id, t.title
  FROM tasks t
  JOIN task_tags tt ON tt.task_id = t.id
  JOIN tags g       ON g.id = tt.tag_id
 WHERE g.name = ?
   AND t.archived_at IS NULL
 ORDER BY t.due_date;
```

Tag names are `COLLATE NOCASE`, so `= 'Frontend'` matches `frontend`.

## 22. Permission lookup for a role

```sql
SELECT p.code
  FROM role_permissions rp
  JOIN permissions p ON p.code = rp.permission_code
 WHERE rp.role_code = ?
 ORDER BY p.category, p.code;
```

---

## Query-writing rules

1. **Bind, never concatenate.** Every value above is a `?` placeholder.
   Column/table names that must vary (sort order) come from a fixed map in the
   repository, not from the request.
2. **Prefix `LIKE` patterns with `ESCAPE '\'`** and escape `%`/`_` in the bound
   value (`db.likeEscape`). SQLite treats backslash as an ordinary character by
   default, unlike MySQL.
3. **Do not rely on `ROW_NUMBER()` for pagination** unless the sort is unique;
   add `id` as the tie-breaker.
4. **Dates are text.** `date('now')` and ISO strings compare correctly because
   the format is fixed-width. Never store a locale-formatted date.
5. **Aggregates over nullable joins** need `COALESCE`; `SUM` of no rows is NULL,
   not 0.
6. **EXPLAIN new predicates.** `INDEXING.md` lists the expected plan.
