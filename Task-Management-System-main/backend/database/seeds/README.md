# Seeds

Ordered seed data for TaskFlow Pro. None of these files contains a real
credential; passwords come from `.env` at run time.

| # | File | Applied by | Contents |
|---|---|---|---|
| 001 | `001_reference_data.sql` | `npm run db:seed:reference` | 53 permissions and 193 role → permission grants |
| 002 | `002_demo_data.js` | `npm run db:seed:demo` | Optional demonstration dataset |

## Reference data (001)

Safe to re-run. Uses `INSERT OR IGNORE`, so adding a permission and running the
command again grants it to the roles listed in the file.

The six role rows are created by migration `002_phase2_enterprise_schema.sql`
because they are part of the schema vocabulary; this file extends them with the
permission catalogue.

## Demo data (002)

Requires:

```powershell
$env:SEED_DEMO_PASSWORD = '<at least 8 characters>'
npm run db:seed:demo
```

Refuses to run when:

- `SEED_DEMO_PASSWORD` is missing or shorter than 8 characters;
- `NODE_ENV=production` unless `SEED_DEMO_FORCE=true`;
- any project already exists (idempotent by inspection).

Every write is inside one transaction, so a failure leaves no partial dataset.

Creates:

- 4 departments (Engineering, Product, Design, Quality) with managers;
- 3 teams (Platform, Mobile, Design Systems) with leaders and members;
- 7 users covering every enterprise role except `system_admin`;
- 4 projects in different statuses, with members and manager auto-membership;
- 14 tasks including subtasks, blocked/in-review/cancelled states, estimates;
- 5 finish-to-start dependencies, one of which makes a task blocked;
- 7 tags and 10 task-tag links;
- 2 timesheets (submitted, approved), 4 manual entries and 1 running timer;
- notification preferences, 3 deduplicated notifications;
- 1 pending task approval;
- 1 AI priority recommendation awaiting human review;
- task history and audit rows.

Demo accounts use the same `SEED_DEMO_PASSWORD`; the administrator from
`npm run db:seed` is unchanged.

The administrator and any `task_manager` account have full Phase 1 functionality.
Until **Phase 3** replaces the inline permission map in
`backend/middleware/authorize.js` with the `role_permissions` table, accounts
holding the new enterprise roles (`organization_manager`, `project_manager`,
`team_leader`, `employee`) can authenticate and read work assigned to them, but
task/team management routes remain restricted to the legacy roles. This is a
middleware limitation, not a data limitation: the rows, grants and constraints
are already in place.
