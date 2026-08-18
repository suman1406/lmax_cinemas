-- Dev/test cluster bootstrap ONLY. Runs once at first container start.
-- Production provisions these login roles separately with real secrets.
--
-- lmax_app        -> RLS-constrained pool for all tenant-scoped request handling.
-- lmax_superadmin -> BYPASSRLS pool used ONLY by /v1/super-admin routes, where
--                    cross-tenant reads are deliberate and take an explicit
--                    tenant_id parameter (backend spec §1.3.5).
--
-- Group roles app_role / superadmin_role (created per-database by migration
-- 0000) carry the actual table grants; these login roles are members.
CREATE ROLE lmax_app LOGIN PASSWORD 'lmax_app';
CREATE ROLE lmax_superadmin LOGIN PASSWORD 'lmax_superadmin' BYPASSRLS;
