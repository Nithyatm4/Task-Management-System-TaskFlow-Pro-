# TaskFlow Pro — Final ER Diagram (Phase 2)

> Source of truth: `backend/database/migrations/*.sql`.
> Generated DDL: `backend/database/schema.sql` (`npm run db:schema`).
> Table-by-table detail: [`DATABASE_SCHEMA.md`](DATABASE_SCHEMA.md).

The model is a **single-organization** schema (Phase 4 explicitly rules out
multi-tenancy), normalised to 3NF. Derived values — project progress, employee
workload, timesheet totals — are views, not stored columns.

---

## 1. Identity and organisation

```mermaid
erDiagram
    roles ||--o{ role_permissions : grants
    permissions ||--o{ role_permissions : "granted to"
    roles ||--o{ users : "role code (legacy aliases in roles.legacy_code)"

    users ||--o{ users : "manager_id (reporting line)"
    users ||--o{ user_sessions : "owns"
    departments ||--o{ users : "department_id"
    users ||--o{ departments : "manager_id"
    departments ||--o{ departments : "parent_id (hierarchy)"

    departments ||--o{ teams : "department_id"
    users ||--o{ teams : "leader_id / created_by"
    teams ||--o{ team_members : contains
    users ||--o{ team_members : "belongs to"

    roles {
        TEXT code PK
        TEXT name
        INTEGER rank UK
        TEXT legacy_code UK
    }
    permissions {
        TEXT code PK
        TEXT category
    }
    users {
        INTEGER id PK
        TEXT email UK
        TEXT role
        INTEGER department_id FK
        INTEGER manager_id FK
        REAL capacity_hours_per_week
        INTEGER is_active
    }
    departments {
        INTEGER id PK
        TEXT name UK
        TEXT code UK
        INTEGER manager_id FK
        INTEGER parent_id FK
    }
    teams {
        INTEGER id PK
        TEXT name UK
        INTEGER department_id FK
        INTEGER leader_id FK
    }
    team_members {
        INTEGER id PK
        INTEGER team_id FK
        INTEGER user_id FK
    }
    user_sessions {
        INTEGER id PK
        INTEGER user_id FK
        TEXT token_id UK
        TEXT expires_at
        TEXT revoked_at
    }
```

---

## 2. Projects, tasks and collaboration

```mermaid
erDiagram
    users ||--o{ projects : "manager_id / created_by"
    departments ||--o{ projects : "department_id"
    projects ||--o{ project_members : has
    users ||--o{ project_members : "member of"

    projects ||--o{ tasks : "project_id"
    users ||--o{ tasks : "created_by / assigned_to"
    teams ||--o{ tasks : "team_id"
    tasks ||--o{ tasks : "parent_task_id (subtasks)"
    tasks ||--o{ tasks : "recurrence_parent_id"
    tasks ||--o{ task_dependencies : "task_id"
    tasks ||--o{ task_dependencies : "depends_on_task_id"
    tasks ||--o{ task_tags : tagged
    tags ||--o{ task_tags : labels
    tasks ||--o{ comments : has
    users ||--o{ comments : writes
    comments ||--o{ comments : "parent_comment_id (replies)"
    tasks ||--o{ attachments : has
    users ||--o{ attachments : uploads

    task_templates ||--o{ task_template_items : contains
    task_template_items ||--o{ task_template_items : "parent_item_id"
    task_templates ||--o{ tasks : "template_id"

    projects {
        INTEGER id PK
        TEXT name UK
        TEXT code UK
        INTEGER manager_id FK
        TEXT status
        TEXT start_date
        TEXT end_date
    }
    project_members {
        INTEGER id PK
        INTEGER project_id FK
        INTEGER user_id FK
        TEXT project_role
    }
    tasks {
        INTEGER id PK
        INTEGER project_id FK
        INTEGER parent_task_id FK
        INTEGER assigned_to FK
        TEXT status
        TEXT priority
        TEXT due_date
        REAL estimated_hours
        TEXT completed_at
        TEXT archived_at
    }
    task_dependencies {
        INTEGER id PK
        INTEGER task_id FK
        INTEGER depends_on_task_id FK
        INTEGER is_mandatory
        TEXT waived_at
    }
    task_templates {
        INTEGER id PK
        TEXT name UK
        INTEGER created_by FK
    }
    task_template_items {
        INTEGER id PK
        INTEGER template_id FK
        INTEGER parent_item_id FK
    }
    comments {
        INTEGER id PK
        INTEGER task_id FK
        INTEGER user_id FK
        INTEGER parent_comment_id FK
    }
    attachments {
        INTEGER id PK
        INTEGER task_id FK
        INTEGER uploaded_by FK
    }
```

`subtasks` is **not** a separate table: a subtask is a row in `tasks` whose
`parent_task_id` points at another task. This avoids duplicating eleven task
columns and lets the hierarchy be arbitrarily deep. Cycle prevention is enforced
by `trg_tasks_parent_no_cycle`. See `SCHEMA_DECISIONS.md` §2.

---

## 3. Work measurement, notifications and governance

```mermaid
erDiagram
    users ||--o{ timesheets : submits
    users ||--o{ time_entries : tracks
    users ||--o{ time_entries : approves
    timesheets ||--o{ time_entries : groups
    tasks ||--o{ time_entries : "spent on"
    projects ||--o{ time_entries : "spent on"

    users ||--o{ notifications : receives
    tasks ||--o{ notifications : "about"
    users ||--o{ notification_preferences : configures

    tasks ||--o{ task_history : "audit trail"
    users ||--o{ task_history : changes

    users ||--o{ task_approvals : requests
    users ||--o{ task_approvals : decides

    users ||--o{ ai_recommendations : requests
    users ||--o{ ai_recommendations : reviews
    projects ||--o{ ai_recommendations : "scoped to"
    tasks ||--o{ ai_recommendations : "scoped to"

    users ||--o{ activity_logs : "legacy feed"
    tasks ||--o{ activity_logs : "legacy feed"

    timesheets {
        INTEGER id PK
        INTEGER user_id FK
        TEXT week_start
        TEXT week_end
        TEXT status
    }
    time_entries {
        INTEGER id PK
        INTEGER user_id FK
        INTEGER task_id FK
        INTEGER project_id FK
        INTEGER timesheet_id FK
        TEXT entry_date
        INTEGER minutes
        TEXT status
    }
    notifications {
        INTEGER id PK
        INTEGER user_id FK
        INTEGER task_id FK
        TEXT type
        TEXT dedupe_key UK
        TEXT read_at
    }
    notification_preferences {
        INTEGER user_id FK
        TEXT channel
        TEXT event_type
        INTEGER enabled
    }
    task_history {
        INTEGER id PK
        INTEGER task_id FK
        INTEGER changed_by FK
        TEXT action
        TEXT field_name
    }
    task_approvals {
        INTEGER id PK
        TEXT entity_type
        INTEGER entity_id
        INTEGER requested_by FK
        INTEGER approver_id FK
        TEXT status
    }
    ai_recommendations {
        INTEGER id PK
        TEXT kind
        INTEGER project_id FK
        INTEGER task_id FK
        TEXT output_json
        TEXT status
    }
    audit_logs {
        INTEGER id PK
        INTEGER user_id "no FK - historical actor"
        TEXT action
        TEXT entity_type
        INTEGER entity_id
        TEXT prev_hash
        TEXT record_hash
    }
```

### Polymorphic references

Two columns intentionally hold a type/id pair rather than a foreign key, because
the target table varies:

| Table | Columns | Allowed `entity_type` / `kind` |
|---|---|---|
| `task_approvals` | `entity_type`, `entity_id` | `task`, `project`, `project_milestone`, `timesheet` |
| `notifications` | `entity_type`, `entity_id` | any auditable entity (task today) |
| `audit_logs` | `entity_type`, `entity_id` | any entity |

Referential integrity for polymorphic rows is enforced by the service layer and
checked in tests. `project_milestone` is reserved for Phase 4; there is no
milestone table yet, and the value is documented as unsupported until then.

`audit_logs.user_id` is deliberately **not** a foreign key: the actor id is
historical evidence, and `ON DELETE SET NULL` would allow a user deletion to
rewrite audit history (see `SCHEMA_DECISIONS.md` §6).

---

## 4. Relationship matrix

Every foreign key, its delete behaviour and the reason.

| Child column | → Parent | ON DELETE | Reason |
|---|---|---|---|
| `users.manager_id` | `users.id` | SET NULL | A departed manager must not delete their reports |
| `users.department_id` | `departments.id` | SET NULL | Keep the user when a department is removed |
| `departments.manager_id` | `users.id` | SET NULL | Keep the department when the manager leaves |
| `departments.parent_id` | `departments.id` | SET NULL | Re-parent children instead of cascading a hierarchy |
| `teams.department_id` | `departments.id` | SET NULL | Keep the team |
| `teams.leader_id` | `users.id` | SET NULL | Keep the team |
| `teams.created_by` | `users.id` | CASCADE | A team has no meaning without its creator (Phase 1 behaviour) |
| `team_members.*` | `teams`/`users` | CASCADE | Membership is a pure link row |
| `user_sessions.user_id` | `users.id` | CASCADE | Sessions die with the account |
| `projects.manager_id` | `users.id` | RESTRICT | Every project must have a valid manager |
| `projects.created_by` | `users.id` | SET NULL | Keep the project |
| `projects.department_id` | `departments.id` | SET NULL | Keep the project |
| `project_members.*` | `projects`/`users` | CASCADE | Membership is a pure link row |
| `tasks.project_id` | `projects.id` | SET NULL | A task survives project removal; projects are archived in practice |
| `tasks.parent_task_id` | `tasks.id` | CASCADE | Deleting a parent removes its subtasks |
| `tasks.recurrence_parent_id` | `tasks.id` | SET NULL | Instances survive the template series |
| `tasks.created_by` | `users.id` | SET NULL | Keep the work when an author leaves |
| `tasks.assigned_to` | `users.id` | SET NULL | Unassign instead of deleting work |
| `tasks.team_id` | `teams.id` | SET NULL | Keep the task |
| `tasks.template_id` | `task_templates.id` | SET NULL | Keep the task |
| `task_dependencies.*` | `tasks.id` | CASCADE | An edge has no meaning without an endpoint |
| `task_tags.*` | `tasks`/`tags` | CASCADE | Pure link row |
| `comments.task_id` | `tasks.id` | CASCADE | Comments belong to the task |
| `comments.user_id` | `users.id` | CASCADE | Phase 1 behaviour |
| `comments.parent_comment_id` | `comments.id` | CASCADE | Replies belong to the thread |
| `attachments.task_id` | `tasks.id` | CASCADE | Attachments belong to the task |
| `attachments.uploaded_by` | `users.id` | CASCADE | Phase 1 behaviour |
| `timesheets.user_id` | `users.id` | CASCADE | Personal timesheet |
| `time_entries.user_id` | `users.id` | CASCADE | Personal time record |
| `time_entries.task_id` | `tasks.id` | SET NULL | Time is financial history; keep it |
| `time_entries.project_id` | `projects.id` | SET NULL | Keep the reported time |
| `time_entries.timesheet_id` | `timesheets.id` | SET NULL | Keep the entry if the sheet is removed |
| `notifications.user_id` | `users.id` | CASCADE | Personal inbox |
| `notifications.task_id` | `tasks.id` | SET NULL | Keep the notification text |
| `notification_preferences.user_id` | `users.id` | CASCADE | Personal settings |
| `task_history.task_id` | `tasks.id` | CASCADE | Task timeline |
| `task_history.changed_by` | `users.id` | SET NULL | Historical attribution |
| `task_approvals.requested_by` | `users.id` | CASCADE | Request belongs to its author |
| `task_approvals.approver_id` | `users.id` | SET NULL | Keep the request |
| `ai_recommendations.requested_by` | `users.id` | CASCADE | Personal request |
| `ai_recommendations.project_id` | `projects.id` | CASCADE | Recommendation is project-scoped |
| `ai_recommendations.task_id` | `tasks.id` | CASCADE | Recommendation is task-scoped |
| `role_permissions.*` | `roles`/`permissions` | CASCADE | Pure link row |
| `activity_logs.user_id` | `users.id` | CASCADE | Legacy Phase 1 feed |
| `activity_logs.task_id` | `tasks.id` | SET NULL | Keep the feed entry |
| `audit_logs.user_id` | *(none)* | — | Append-only evidence (see above) |
