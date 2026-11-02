-- ============================================================================
-- TaskFlow Pro — Phase 2: database-enforced business rules
-- ============================================================================
-- Rules that SQLite CHECK constraints cannot express (they need a subquery)
-- are implemented as triggers. Each one raises ABORT with a stable message; the
-- API error handler maps SQLITE_CONSTRAINT_TRIGGER to HTTP 409/422.
--
-- Everything here fires only for the new Phase 2 tables or for columns that
-- Phase 1 never writes, so the running Phase 1 API is unaffected.
-- ============================================================================

-- ── audit history is append-only ────────────────────────────────────────────
CREATE TRIGGER IF NOT EXISTS trg_audit_logs_no_update
BEFORE UPDATE ON audit_logs
BEGIN
  SELECT RAISE(ABORT, 'audit_logs is append-only');
END;

CREATE TRIGGER IF NOT EXISTS trg_audit_logs_no_delete
BEFORE DELETE ON audit_logs
BEGIN
  SELECT RAISE(ABORT, 'audit_logs is append-only');
END;

-- ── task dependency integrity ───────────────────────────────────────────────
-- Finish-to-start edges must not form a cycle. The trigger walks the existing
-- graph from the proposed prerequisite; if it reaches the dependent task, the
-- edge would close a loop.
CREATE TRIGGER IF NOT EXISTS trg_task_dependencies_no_cycle_insert
BEFORE INSERT ON task_dependencies
WHEN EXISTS (
  WITH RECURSIVE reach(id) AS (
    SELECT depends_on_task_id
      FROM task_dependencies
     WHERE task_id = NEW.depends_on_task_id
    UNION
    SELECT d.depends_on_task_id
      FROM task_dependencies d
      JOIN reach r ON d.task_id = r.id
  )
  SELECT 1 FROM reach WHERE id = NEW.task_id
)
BEGIN
  SELECT RAISE(ABORT, 'circular task dependency');
END;

CREATE TRIGGER IF NOT EXISTS trg_task_dependencies_no_cycle_update
BEFORE UPDATE OF task_id, depends_on_task_id ON task_dependencies
WHEN EXISTS (
  WITH RECURSIVE reach(id) AS (
    SELECT depends_on_task_id
      FROM task_dependencies
     WHERE task_id = NEW.depends_on_task_id AND id <> OLD.id
    UNION
    SELECT d.depends_on_task_id
      FROM task_dependencies d
      JOIN reach r ON d.task_id = r.id
     WHERE d.id <> OLD.id
  )
  SELECT 1 FROM reach WHERE id = NEW.task_id
)
BEGIN
  SELECT RAISE(ABORT, 'circular task dependency');
END;

-- A task may only be completed when every mandatory, unwaived prerequisite is
-- complete (or cancelled). The override path is the waiver columns.
CREATE TRIGGER IF NOT EXISTS trg_tasks_completion_requires_dependencies
BEFORE UPDATE OF status ON tasks
WHEN NEW.status IN ('completed','done')
 AND OLD.status NOT IN ('completed','done')
 AND EXISTS (
   SELECT 1
     FROM task_dependencies d
     JOIN tasks dep ON dep.id = d.depends_on_task_id
    WHERE d.task_id = NEW.id
      AND d.is_mandatory = 1
      AND d.waived_at IS NULL
      AND dep.status NOT IN ('completed','done','cancelled')
 )
BEGIN
  SELECT RAISE(ABORT, 'task has unfinished dependencies');
END;

-- ── task hierarchy integrity ────────────────────────────────────────────────
-- Walking up from the proposed parent must never reach the task being moved.
CREATE TRIGGER IF NOT EXISTS trg_tasks_parent_no_cycle
BEFORE UPDATE OF parent_task_id ON tasks
WHEN NEW.parent_task_id IS NOT NULL AND EXISTS (
  WITH RECURSIVE ancestors(id, parent) AS (
    SELECT id, parent_task_id FROM tasks WHERE id = NEW.parent_task_id
    UNION ALL
    SELECT t.id, t.parent_task_id
      FROM tasks t
      JOIN ancestors a ON t.id = a.parent
     WHERE a.parent IS NOT NULL
  )
  SELECT 1 FROM ancestors WHERE id = NEW.id OR parent = NEW.id
)
BEGIN
  SELECT RAISE(ABORT, 'circular task hierarchy');
END;

-- A subtask must live in the same project as its parent.
CREATE TRIGGER IF NOT EXISTS trg_tasks_parent_same_project_insert
BEFORE INSERT ON tasks
WHEN NEW.parent_task_id IS NOT NULL
 AND IFNULL((SELECT project_id FROM tasks WHERE id = NEW.parent_task_id), -1)
     <> IFNULL(NEW.project_id, -1)
BEGIN
  SELECT RAISE(ABORT, 'subtask must belong to the same project as its parent');
END;

CREATE TRIGGER IF NOT EXISTS trg_tasks_parent_same_project_update
BEFORE UPDATE OF parent_task_id, project_id ON tasks
WHEN NEW.parent_task_id IS NOT NULL
 AND IFNULL((SELECT project_id FROM tasks WHERE id = NEW.parent_task_id), -1)
     <> IFNULL(NEW.project_id, -1)
BEGIN
  SELECT RAISE(ABORT, 'subtask must belong to the same project as its parent');
END;

-- ── assignment integrity ────────────────────────────────────────────────────
-- A project task can only be assigned to a current member of that project.
CREATE TRIGGER IF NOT EXISTS trg_tasks_assignee_is_member_insert
BEFORE INSERT ON tasks
WHEN NEW.project_id IS NOT NULL AND NEW.assigned_to IS NOT NULL
 AND NOT EXISTS (
   SELECT 1 FROM project_members pm
    WHERE pm.project_id = NEW.project_id AND pm.user_id = NEW.assigned_to
 )
BEGIN
  SELECT RAISE(ABORT, 'assignee is not a member of the project');
END;

CREATE TRIGGER IF NOT EXISTS trg_tasks_assignee_is_member_update
BEFORE UPDATE OF project_id, assigned_to ON tasks
WHEN NEW.project_id IS NOT NULL AND NEW.assigned_to IS NOT NULL
 AND NOT EXISTS (
   SELECT 1 FROM project_members pm
    WHERE pm.project_id = NEW.project_id AND pm.user_id = NEW.assigned_to
 )
BEGIN
  SELECT RAISE(ABORT, 'assignee is not a member of the project');
END;

-- Only active users may join a project.
CREATE TRIGGER IF NOT EXISTS trg_project_members_active_user
BEFORE INSERT ON project_members
WHEN NOT EXISTS (SELECT 1 FROM users WHERE id = NEW.user_id AND is_active = 1)
BEGIN
  SELECT RAISE(ABORT, 'project member must be an active user');
END;

-- ── project manager integrity ───────────────────────────────────────────────
CREATE TRIGGER IF NOT EXISTS trg_projects_manager_active_insert
BEFORE INSERT ON projects
WHEN NOT EXISTS (SELECT 1 FROM users WHERE id = NEW.manager_id AND is_active = 1)
BEGIN
  SELECT RAISE(ABORT, 'project manager must be an active user');
END;

CREATE TRIGGER IF NOT EXISTS trg_projects_manager_active_update
BEFORE UPDATE OF manager_id ON projects
WHEN NOT EXISTS (SELECT 1 FROM users WHERE id = NEW.manager_id AND is_active = 1)
BEGIN
  SELECT RAISE(ABORT, 'project manager must be an active user');
END;

-- The manager is always a member, so authorisation checks never need a special
-- case for "manager but not in project_members".
CREATE TRIGGER IF NOT EXISTS trg_projects_manager_membership_insert
AFTER INSERT ON projects
BEGIN
  INSERT OR IGNORE INTO project_members (project_id, user_id, project_role, added_by)
  VALUES (NEW.id, NEW.manager_id, 'manager', NEW.created_by);
END;

CREATE TRIGGER IF NOT EXISTS trg_projects_manager_membership_update
AFTER UPDATE OF manager_id ON projects
WHEN OLD.manager_id <> NEW.manager_id
BEGIN
  INSERT OR IGNORE INTO project_members (project_id, user_id, project_role, added_by)
  VALUES (NEW.id, NEW.manager_id, 'manager', NEW.created_by);

  UPDATE project_members
     SET project_role = 'member'
   WHERE project_id = NEW.id
     AND user_id = OLD.manager_id
     AND project_role = 'manager';
END;

CREATE TRIGGER IF NOT EXISTS trg_project_members_keep_manager_delete
BEFORE DELETE ON project_members
WHEN EXISTS (
  SELECT 1 FROM projects p
   WHERE p.id = OLD.project_id AND p.manager_id = OLD.user_id
)
BEGIN
  SELECT RAISE(ABORT, 'the project manager cannot be removed from the project');
END;

CREATE TRIGGER IF NOT EXISTS trg_project_members_keep_manager_role
BEFORE UPDATE OF project_role ON project_members
WHEN OLD.project_role = 'manager'
 AND NEW.project_role <> 'manager'
 AND EXISTS (
   SELECT 1 FROM projects p
    WHERE p.id = OLD.project_id AND p.manager_id = OLD.user_id
 )
BEGIN
  SELECT RAISE(ABORT, 'the project manager role cannot be downgraded');
END;

-- ── department hierarchy integrity ──────────────────────────────────────────
CREATE TRIGGER IF NOT EXISTS trg_departments_parent_no_cycle
BEFORE UPDATE OF parent_id ON departments
WHEN NEW.parent_id IS NOT NULL AND EXISTS (
  WITH RECURSIVE ancestors(id, parent) AS (
    SELECT id, parent_id FROM departments WHERE id = NEW.parent_id
    UNION ALL
     SELECT d.id, d.parent_id
       FROM departments d
       JOIN ancestors a ON d.id = a.parent
      WHERE a.parent IS NOT NULL
  )
  SELECT 1 FROM ancestors WHERE id = NEW.id OR parent = NEW.id
)
BEGIN
  SELECT RAISE(ABORT, 'circular department hierarchy');
END;

-- ── never remove the last active administrator ──────────────────────────────
CREATE TRIGGER IF NOT EXISTS trg_users_keep_last_admin_update
BEFORE UPDATE OF role, is_active ON users
WHEN OLD.role IN ('admin','system_admin')
 AND OLD.is_active = 1
 AND NOT (NEW.role IN ('admin','system_admin') AND NEW.is_active = 1)
 AND NOT EXISTS (
   SELECT 1 FROM users
    WHERE id <> OLD.id
      AND role IN ('admin','system_admin')
      AND is_active = 1
 )
BEGIN
  SELECT RAISE(ABORT, 'cannot remove the last active administrator');
END;

CREATE TRIGGER IF NOT EXISTS trg_users_keep_last_admin_delete
BEFORE DELETE ON users
WHEN OLD.role IN ('admin','system_admin')
 AND OLD.is_active = 1
 AND NOT EXISTS (
   SELECT 1 FROM users
    WHERE id <> OLD.id
      AND role IN ('admin','system_admin')
      AND is_active = 1
 )
BEGIN
  SELECT RAISE(ABORT, 'cannot remove the last active administrator');
END;
