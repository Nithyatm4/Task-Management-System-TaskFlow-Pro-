-- ============================================================================
-- TaskFlow Pro — seed 001: RBAC reference data (idempotent)
-- ============================================================================
-- Run with:  npm run db:seed:reference
--
-- The six role rows themselves are created by migration 002 because they are
-- part of the schema vocabulary. This file adds the permission catalogue and
-- the role → permission grants. It is data, not DDL, so it can be re-run and
-- extended without a migration.
--
-- Phase 3 will read these tables from the authorisation middleware. Phase 1
-- keeps its small inline permission map until then; the two agree on intent.
-- ============================================================================

INSERT OR IGNORE INTO permissions (code, name, category, description) VALUES
  ('*',                     'All permissions',              'system',        'Wildcard granted to System Administrator only'),
  ('task:read:own',         'Read own tasks',               'task',          'See tasks assigned to or created by the caller'),
  ('task:read:any',         'Read any task',                'task',          'See every task in the organization'),
  ('task:create',           'Create tasks',                 'task',          NULL),
  ('task:update:own',       'Update own tasks',             'task',          'Edit tasks assigned to or created by the caller'),
  ('task:update:any',       'Update any task',              'task',          NULL),
  ('task:delete',           'Delete or archive tasks',      'task',          NULL),
  ('task:assign',           'Assign tasks',                 'task',          NULL),
  ('task:approve',          'Approve task completion',      'task',          NULL),
  ('project:read:own',      'Read own projects',            'project',       'See projects the caller is a member of'),
  ('project:read:any',      'Read any project',             'project',       NULL),
  ('project:create',        'Create projects',              'project',       NULL),
  ('project:update:own',    'Update own projects',          'project',       'Edit projects the caller manages'),
  ('project:update:any',    'Update any project',           'project',       NULL),
  ('project:archive',       'Archive projects',             'project',       NULL),
  ('project:manage_members','Manage project members',       'project',       NULL),
  ('team:read',             'Read teams',                   'team',          NULL),
  ('team:create',           'Create teams',                 'team',          NULL),
  ('team:manage',           'Update or delete teams',       'team',          NULL),
  ('team:manage_members',   'Manage team membership',       'team',          NULL),
  ('department:read',       'Read departments',             'department',    NULL),
  ('department:create',     'Create departments',           'department',    NULL),
  ('department:update',     'Update departments',           'department',    NULL),
  ('department:delete',     'Deactivate departments',       'department',    NULL),
  ('user:read:own',         'Read own profile',             'user',          NULL),
  ('user:read:any',         'Read any profile',             'user',          NULL),
  ('user:create',           'Create users',                 'user',          NULL),
  ('user:update:any',       'Update any profile',           'user',          NULL),
  ('user:deactivate',       'Deactivate users',             'user',          NULL),
  ('user:assign_role',      'Assign roles',                 'user',          'Subject to the escalation rule'),
  ('user:list:assignable',  'List assignable users',        'user',          'Populate assignee pickers'),
  ('comment:create',        'Comment',                      'collaboration', NULL),
  ('comment:moderate',      'Moderate comments',            'collaboration', NULL),
  ('attachment:create',     'Upload attachments',           'collaboration', NULL),
  ('attachment:delete',     'Delete attachments',           'collaboration', NULL),
  ('time:track:own',        'Track own time',               'time',          NULL),
  ('time:read:own',         'Read own time',                'time',          NULL),
  ('time:read:any',         'Read any time entry',          'time',          NULL),
  ('time:approve',          'Approve timesheets',           'time',          NULL),
  ('report:read:own',       'Read own reports',             'reporting',     NULL),
  ('report:read:any',       'Read organization reports',    'reporting',     NULL),
  ('report:export',         'Export reports',               'reporting',     'PDF / Excel export'),
  ('audit:read',            'Read audit logs',              'governance',    NULL),
  ('approval:request',      'Request approval',             'governance',    NULL),
  ('approval:decide',       'Decide approvals',             'governance',    NULL),
  ('ai:use',                'Use the AI assistant',         'governance',    NULL),
  ('ai:review',             'Review AI recommendations',    'governance',    NULL),
  ('notification:read:own', 'Read own notifications',       'notification',  NULL),
  ('notification:manage:own','Manage notification settings','notification',  NULL),
  ('activity:read:own',     'Read own activity',            'activity',      NULL),
  ('activity:read:any',     'Read organization activity',   'activity',      NULL),
  ('profile:read:own',      'Read own profile',             'profile',       NULL),
  ('profile:update:own',    'Update own profile',           'profile',       NULL);

-- System administrator: wildcard.
INSERT OR IGNORE INTO role_permissions (role_code, permission_code)
SELECT 'system_admin', code FROM permissions;

-- Organization manager: everything except the System Administrator wildcard.
INSERT OR IGNORE INTO role_permissions (role_code, permission_code)
SELECT 'organization_manager', code FROM permissions WHERE code <> '*';

-- Project manager: delivery, membership, approvals and project reporting.
INSERT OR IGNORE INTO role_permissions (role_code, permission_code) VALUES
  ('project_manager', 'project:read:own');

INSERT OR IGNORE INTO role_permissions (role_code, permission_code) VALUES
  ('project_manager', 'task:read:any'),
  ('project_manager', 'task:create'),
  ('project_manager', 'task:update:any'),
  ('project_manager', 'task:delete'),
  ('project_manager', 'task:assign'),
  ('project_manager', 'task:approve'),
  ('project_manager', 'project:read:any'),
  ('project_manager', 'project:create'),
  ('project_manager', 'project:update:any'),
  ('project_manager', 'project:archive'),
  ('project_manager', 'project:manage_members'),
  ('project_manager', 'team:read'),
  ('project_manager', 'user:read:any'),
  ('project_manager', 'user:list:assignable'),
  ('project_manager', 'comment:create'),
  ('project_manager', 'comment:moderate'),
  ('project_manager', 'attachment:create'),
  ('project_manager', 'attachment:delete'),
  ('project_manager', 'time:track:own'),
  ('project_manager', 'time:read:own'),
  ('project_manager', 'time:read:any'),
  ('project_manager', 'time:approve'),
  ('project_manager', 'report:read:own'),
  ('project_manager', 'report:read:any'),
  ('project_manager', 'report:export'),
  ('project_manager', 'approval:request'),
  ('project_manager', 'approval:decide'),
  ('project_manager', 'ai:use'),
  ('project_manager', 'ai:review'),
  ('project_manager', 'notification:read:own'),
  ('project_manager', 'notification:manage:own'),
  ('project_manager', 'activity:read:own'),
  ('project_manager', 'activity:read:any'),
  ('project_manager', 'profile:read:own'),
  ('project_manager', 'profile:update:own');

-- Team leader: team-scoped execution and approvals.
INSERT OR IGNORE INTO role_permissions (role_code, permission_code) VALUES
  ('team_leader', 'task:read:any'),
  ('team_leader', 'task:create'),
  ('team_leader', 'task:update:any'),
  ('team_leader', 'task:assign'),
  ('team_leader', 'task:approve'),
  ('team_leader', 'project:read:own'),
  ('team_leader', 'team:read'),
  ('team_leader', 'team:manage_members'),
  ('team_leader', 'user:read:any'),
  ('team_leader', 'user:list:assignable'),
  ('team_leader', 'comment:create'),
  ('team_leader', 'attachment:create'),
  ('team_leader', 'time:track:own'),
  ('team_leader', 'time:read:own'),
  ('team_leader', 'time:read:any'),
  ('team_leader', 'time:approve'),
  ('team_leader', 'report:read:own'),
  ('team_leader', 'approval:request'),
  ('team_leader', 'approval:decide'),
  ('team_leader', 'ai:use'),
  ('team_leader', 'notification:read:own'),
  ('team_leader', 'notification:manage:own'),
  ('team_leader', 'activity:read:own'),
  ('team_leader', 'activity:read:any'),
  ('team_leader', 'profile:read:own'),
  ('team_leader', 'profile:update:own');

-- Employee: own work, collaboration and time tracking.
INSERT OR IGNORE INTO role_permissions (role_code, permission_code) VALUES
  ('employee', 'task:read:own'),
  ('employee', 'task:create'),
  ('employee', 'task:update:own'),
  ('employee', 'project:read:own'),
  ('employee', 'team:read'),
  ('employee', 'comment:create'),
  ('employee', 'attachment:create'),
  ('employee', 'time:track:own'),
  ('employee', 'time:read:own'),
  ('employee', 'report:read:own'),
  ('employee', 'approval:request'),
  ('employee', 'ai:use'),
  ('employee', 'notification:read:own'),
  ('employee', 'notification:manage:own'),
  ('employee', 'activity:read:own'),
  ('employee', 'profile:read:own'),
  ('employee', 'profile:update:own');

-- Viewer: read-only access to shared work.
INSERT OR IGNORE INTO role_permissions (role_code, permission_code) VALUES
  ('viewer', 'task:read:own'),
  ('viewer', 'project:read:own'),
  ('viewer', 'team:read'),
  ('viewer', 'time:read:own'),
  ('viewer', 'report:read:own'),
  ('viewer', 'notification:read:own'),
  ('viewer', 'notification:manage:own'),
  ('viewer', 'activity:read:own'),
  ('viewer', 'profile:read:own'),
  ('viewer', 'profile:update:own');
