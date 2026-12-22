-- Phase 10 — AI assistant lifecycle support.
--
-- 1. Project managers review AI recommendations for the projects they deliver,
--    so grant `ai:review` alongside the existing `ai:use` grant.
-- 2. AI generation enforces a per-user daily request quota and lists
--    recommendations by requester; index that access path.
--
-- Grant is conditional on the reference rows already existing so the migration
-- stays safe on databases migrated before reference seeding.

INSERT OR IGNORE INTO role_permissions (role_code, permission_code)
SELECT 'project_manager', 'ai:review'
 WHERE EXISTS (SELECT 1 FROM roles WHERE code = 'project_manager')
   AND EXISTS (SELECT 1 FROM permissions WHERE code = 'ai:review');

CREATE INDEX IF NOT EXISTS idx_ai_recommendations_requester
  ON ai_recommendations (requested_by, created_at);
