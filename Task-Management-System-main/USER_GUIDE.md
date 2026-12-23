# User Guide

TaskFlow Pro helps teams plan projects, break work into tasks, manage deadlines
and dependencies, track time, approve changes and see delivery health — with an
optional AI assistant that never changes data without human approval.

---

## 1. Signing in and finding your way

1. Open the application URL (local default `http://localhost:5000`; production
   uses the HTTPS address configured by your administrator).
2. Sign in on the landing page with your e-mail and password. If you do not
   have an account, ask an administrator to create one; public self-registration
   creates a read-only **viewer** account and may be restricted.
3. Use the sidebar to navigate. Your visible pages and buttons depend on your
   role and project membership. If a page says you do not have access, contact
   an administrator or project manager rather than retrying repeatedly.
4. Use **Profile** (top-right/user menu) to update your details, change your
   password, review active sessions and sign out. Sign out of shared computers.

Forgot password: choose **Forgot password** on the login screen and enter your
e-mail address. If the account exists and e-mail delivery is configured, a
one-time reset link is sent to your inbox. Open the link, choose a new password
(twice), then sign in with the new password; existing sessions are signed out.
The link expires and can be used only once. If e-mail delivery is not configured
in your environment, ask an administrator to reset your password. Password
reset request responses are intentionally generic for security.

### Roles at a glance

| Role | Typical responsibilities |
|---|---|
| **System administrator** | Full configuration and governance: users, roles, departments, teams, projects, audit verification, reports, AI review |
| **Organization manager** | Organization-wide oversight: projects/tasks, reports/exports, users/departments/teams, approvals, audit visibility, AI review |
| **Project manager** | Plan and run projects: create projects, manage members/milestones, create/assign/approve tasks, review timesheets, review AI plans, project reports |
| **Team leader** | Deliver work in projects they belong to: create/update/assign tasks, approve task work where permitted, track time, use AI generation/advice; cannot create projects or export organization reports |
| **Employee** | Work on assigned tasks, update statuses, comment, attach files, log time, submit timesheets, view own notifications/workload; cannot review/apply AI recommendations |
| **Viewer** | Read-only access to projects/tasks in their membership scope; can maintain own profile |

Some actions also depend on scope: membership of the project, being the
creator/assignee of a task, being the timesheet owner or approver, being the
project manager or a nominated approver. Two people with different projects
can have different effective access.

---

## 2. Dashboard

The **Dashboard** shows a snapshot scoped to what you may see:

* project and task totals, overdue counts and status distribution
* upcoming or overdue work and recent activity/notifications
* links into projects, tasks, timesheets and reports
* for managers/admins: organization-level summary cards and an admin dashboard
  shortcut where available

Numbers refresh from live data. Click a card or chart segment to move to the
related list. If a newly created item is missing, check that it belongs to a
project you are a member of (or a project you manage).

---

## 3. Projects and milestones

### Create and manage a project

Users with project creation permission can open **Projects → New project**:
enter a name, optional code and description, choose a **project manager**,
status (`planning`, `active`, `on_hold`, `completed`, `cancelled`), priority,
start/end dates and initial members.

* The project manager must be an active user and is automatically a project
  member. The manager cannot be removed from the member list until the project
  manager is changed.
* Add or remove members from the project detail page. Members can see the
  project and its tasks subject to their role; non-members generally cannot.
* Edit details or archive/delete according to your permissions. Archived
  projects can be restored where the restore action is available.
* Project detail shows progress, tasks, deadlines, members and milestones.

### Milestones and approvals

On a project's detail page, add milestones with a title, due date and optional
description. A milestone starts **open**.

To mark a milestone complete:

1. Request approval on the milestone (choose an approver or rely on the
   default chain: project manager → creator → administrator; the requester is
   skipped as approver).
2. The nominated approver opens the approval/notification, reviews details and
   **approves** or **rejects** with a note.
3. Approval completes the milestone transactionally. Rejection leaves it open
   so it can be corrected and resubmitted.

You cannot approve your own request; ask another eligible approver. Approval
history is available in the audit/approval view to authorized users.

---

## 4. Tasks and delivery workflow

### Task statuses

| Status | Meaning |
|---|---|
| `backlog` | Captured but not yet ready/prioritized for the sprint |
| `todo` | Ready to be worked on |
| `inprogress` | Actively being worked on |
| `in_review` | Work complete, awaiting review |
| `blocked` | Cannot proceed; note the blocker in comments/description |
| `completed` | Finished (completion time recorded) |
| `cancelled` | Will not be done |

`done` is accepted as another name for `completed`. Moves must follow the
allowed lifecycle graph; the UI disables illegal moves and the API returns a
conflict if an invalid transition is attempted. Reopen/cancel actions follow
the same rules.

### Creating and editing tasks

From **Tasks → New task**, **Projects → project → Add task**, or a Kanban
column action, set at minimum a title and project. You can also provide:

* description and priority (`low`, `medium`, `high`, `critical`)
* assignee (must be an active project member) and due/start dates
* estimated hours and initial status
* parent task (for a one-level subtask) or template

Only users with appropriate project/task permission can create, edit, assign
or delete. Team leaders and managers can manage tasks in their projects;
employees primarily update work assigned to them or that they own.

### Tasks list, details and Kanban

* **Tasks** page: search, filter by project/status/priority/assignee, sort and
  page through results.
* **Kanban** page: view tasks by status and move cards through allowed
  transitions; changes are validated server-side, not just in the browser.
* **Task detail** page: description, assignee, dates, estimate, status actions,
  subtasks, dependencies, comments, attachments, approvals and history/activity.
* **Create task** page: focused creation form for a new task.

Keep blockers visible with the `blocked` status and a comment so the team sees
why. Overdue work is highlighted based on due date and non-completed status.

### Subtasks

Open a task and add a subtask. Subtasks are one level deep (a subtask cannot
have its own subtask), must be in the same project, and contribute to parent
progress. Parent completion should wait for required child work; blocked
dependencies are explained by the service error message.

### Dependencies and waivers

On a task's dependency section, add a dependency on another task in the same
project (for example finish-to-start, mandatory/optional, lag days):

* Self-dependencies, duplicates and circular chains are rejected.
* A task with an open mandatory dependency cannot be marked `completed`.
* A user with task approval permission can **waive** a dependency with a
  written reason when parallel work is intentionally allowed. Waivers are
  recorded and audited; they are not silent deletions.

Remove a dependency only if you have permission and the workflow allows it.

### Comments and attachments

* Add comments on a task to discuss decisions and blockers; replies form a
  one-level thread. Comments are stored as text and shown escaped/safely in
  the UI — do not expect HTML formatting.
* Upload attachments from task detail. Accepted files are bounded by size
  (default 10 MiB) and checked by extension **and** file content. Uploaded
  files are stored under server-generated names; the original filename is
  metadata only. Download from the attachment list; files open/download with
  attachment disposition and `nosniff` protection. See the detail page for the
  current allowed file types (typically images, PDF, text/CSV and selected
  Office formats). Server administrators can adjust size/type policy; never
  upload untrusted executables or secrets.
* Remove an attachment only if you have permission and no retention rule
  requires it.

### Templates and recurring work

The **Task templates** page lets authorized users save a reusable task tree
(title, description, estimate, priority, nested items). Applying a template to
a project creates the tasks/subtasks atomically; you can edit them afterwards.

A task can be configured with a recurrence rule such as
`FREQ=DAILY;INTERVAL=1`, `FREQ=WEEKLY;INTERVAL=2` or
`FREQ=MONTHLY;INTERVAL=1` (availability depends on permissions and form
fields). When the task is completed, the next occurrence is created according
to the rule and visible in the project.

---

## 5. Approvals

### Task approvals

Use the task detail approval section to request approval from a chosen
approver or the default chain. You cannot approve your own request. Approvers
receive a notification; approving/rejecting records reviewer, timestamp and
comment in `task_approvals` and audit history. Approval actions may apply the
workflow transition defined by the task service (for example completion);
always review the task state after approval.

### Unified approval history

Managers/admins (and users with approval decision permission) can see pending
and historical task, milestone and timesheet approvals from the approvals view
or audit area. Timesheet approval is described below. Pending requests should
be actioned promptly; notifications remind approvers.

---

## 6. Time tracking, timesheets and workload

### Timer and manual entries

* Open a task and start the **timer**; only one timer can run per user at a
  time. Stopping it records elapsed time against the task.
* Or add a manual entry from **Timesheets** or the task/time entry form: choose
  task/project, date, minutes (or hours if the form offers it), description and
  billable flag.
* Entries are grouped into a weekly timesheet (weeks start Monday). Draft
  entries can be edited/deleted by their owner while the timesheet is not
  locked. Submitted or approved timesheets lock their entries.

### Submit, approve, reject

1. Open **Timesheets**, choose the week and create/review the weekly sheet.
2. Submit the timesheet when the total is correct; it becomes `submitted` and
   its entries are locked.
3. A manager/team leader with time approval permission reviews and either
   **approves** (permanently locking, storing reviewer and comment) or
   **rejects** with a reason.
4. A rejected timesheet returns to an editable state so the owner can correct
   and resubmit. Approved entries remain immutable.

### Workload and time reports

* **Workload** shows team members' allocated estimated hours, logged hours,
  remaining effort and utilization for a chosen week/date range. Use it to
  spot over-allocation; it is a planning aid, not an automatic assignment
  system.
* **Time reports** provide estimated vs actual, utilization, by-project,
  by-task and weekly-trend views scoped to your role. Team leaders/managers see
  their permitted scope; employees see their own data.
* Managers can download reports from **Analytics** as CSV, Excel-compatible
  `.xls` or PDF where `report:export` is granted.

---

## 7. Notifications and real-time updates

The notification bell/inbox shows unread count and recent updates (task
assignments, comments, approvals, deadlines, timesheet actions and AI review
events as generated by the server). Open **Notifications** to filter unread,
mark one or all as read, and delete notifications. Preferences let you choose
which events notify you in-app/e-mail where supported.

When the browser is connected, Socket.IO pushes new notifications to your open
session without refreshing; a page refresh always reloads authoritative data.
Repeated identical reminders are de-duplicated by the server. If you see no
real-time update, check your network/proxy WebSocket settings; the inbox still
works after refresh.

---

## 8. Analytics, reports and audit

### Analytics

**Analytics** provides scoped views for projects, employees, teams, status
distribution, overdue work and delivery performance. Use filters to narrow by
date/project where available. Export buttons produce downloadable files:
CSV for spreadsheets, Excel-compatible HTML `.xls`, and simple PDF tables.

Exports contain the same rows your role is allowed to view in the JSON view.
If export returns access denied, you have view access without export
permission (for example a team leader exporting organization reports).

### Audit trail

Authorized administrators/managers can open **Audit** to search immutable
activity records by actor, action, entity, date range and request id. Audit
entries are append-only and hash-chained: each row includes the previous hash,
and the **Verify audit chain** action checks the entire chain and reports any
break. Use it during incident review and before/after sensitive changes.

Task activity/history is a user-facing timeline on the task detail page; it is
separate from the security audit log but complements it. Audit does not store
passwords, tokens, prompts, AI provider responses or API keys.

---

## 9. AI assistant

Open **AI assistant** from the sidebar, or use AI actions available on project
and task pages. The assistant supports:

* **Task plan generation** for a project: proposes task titles/descriptions,
  priorities, estimates, subtasks and dependencies.
* **Priority recommendation** for a task, with an explanation.
* **Deadline risk analysis** for a project, separating deterministic
  rule-based indicators from optional AI predictions.
* **Workload recommendation** suggestions (advisory only).
* **Project summary** (advisory only).

### Human approval workflow

1. Choose the action and provide optional focus/context. The server enforces a
   daily request quota per user (UTC day; default 50) and records the
   recommendation as **pending**.
2. Open the recommendation to read its result and **source** label:
   `local_rule_engine` (built-in deterministic rules) or `external_ai` (an
   administrator configured an external provider). External provider failures
   produce a safe error and do not create a recommendation.
3. A reviewer with permission chooses **Accept** or **Reject** with an optional
   note. Accepting does not modify any project data.
4. For an accepted **task plan** or **priority** recommendation, choose which
   suggestion refs to apply (task plans) and click **Apply**. Task creation and
   dependencies run in one transaction; if any write fails, everything rolls
   back and the recommendation stays accepted so it can be retried after the
   cause is fixed. Applying again after success is blocked.
5. **Summary**, risk analysis and workload recommendations are advisory and
   cannot be applied; use their insights to take manual action.

The AI never reassigns people, changes status, deletes work or auto-completes
tasks. Risk analysis deliberately keeps rule-based risk indicators separate
from AI predictions so you can judge confidence. External keys are configured
only by administrators in server environment variables and are never shown in
the UI, audit log or browser response.

Quota reached? Wait until the next UTC day or ask an administrator to review
the configured limit. If AI is disabled, local deterministic suggestions still
work and are labelled `local_rule_engine`.

---

## 10. Administration tasks

* **Users**: create/edit/deactivate users, assign roles (within escalation
  limits), reset passwords, inspect allowed activity. Deactivating a user ends
  their active sessions; the last active system administrator cannot be
  deleted or deactivated.
* **Departments and teams**: organize users; departments support parent
  hierarchy, teams have leaders/members. A user must be active to be added.
* **Projects**: manage lifecycle, membership, milestones.
* **Audit verification** and **Analytics/export** for governance.
* **Approval history** across tasks, milestones and timesheets.
* **Profile/sessions**: revoke individual sessions if a device is lost.

Role changes and deactivations take effect on the next request because
authorization re-loads the user and session from the database.

---

## 11. Security tips for everyday use

* Use a unique password and sign out on shared devices; revoke unknown
  sessions in Profile.
* Do not paste passwords, API keys or tokens into task titles/comments,
  attachments or AI prompts — audit and comments may be visible to others.
* Treat AI output as a draft suggestion; review before accepting/applying.
* Check the file type/size before uploading and never upload executables or
  confidential credentials.
* If a page behaves unexpectedly, note the request id shown/logged for an
  administrator and avoid repeatedly submitting the same form.

---

## 12. Quick role walkthroughs

**Employee:** sign in → Dashboard → Tasks (filter “assigned to me”) → open task
→ move status → comment/upload → start/stop timer → Timesheets → create/submit
week → Notifications.

**Team leader:** everything for delivery in member projects → create/assign
tasks, manage dependencies → review/approve task requests as nominated →
approve timesheets for scope → use AI priority/plan generation (review/apply
requires permission) → view team workload/time reports.

**Project manager:** Projects → create project, add members, milestones →
approve milestone requests → Tasks/templates/Kanban → timesheet approvals →
Analytics and exports → AI generation, accept/review and apply plans →
project reports.

**Organization manager / system administrator:** Dashboard/admin dashboard →
users/departments/teams → organization reporting/exports → audit logs and
chain verification → AI review/configuration oversight → profile security.

If a feature described here is not visible, your role or project scope may not
include it; the API enforces the same boundaries, so this is expected rather
than a browser bug.
