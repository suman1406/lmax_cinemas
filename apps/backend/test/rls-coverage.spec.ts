import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MIGRATE_URL } from './helpers/test-db';

/**
 * The structural CI gate from backend spec §3.10.1: a tenant-scoped table
 * without an RLS policy must fail the build. Grows automatically as
 * migrations add tables — nothing to remember.
 */
describe('RLS coverage and grant audit', () => {
  let admin: Pool;

  beforeAll(() => {
    admin = new Pool({ connectionString: MIGRATE_URL });
  });

  afterAll(async () => {
    await admin.end();
  });

  it('every table with a tenant_id column has RLS enabled, forced, and at least one policy', async () => {
    const res = await admin.query(`
      SELECT c.relname                       AS table_name,
             c.relrowsecurity                AS rls_enabled,
             c.relforcerowsecurity           AS rls_forced,
             (SELECT count(*)::int FROM pg_policies p
               WHERE p.schemaname = 'public' AND p.tablename = c.relname) AS policy_count
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public'
        AND c.relkind = 'r'
        AND EXISTS (
          SELECT 1 FROM information_schema.columns col
          WHERE col.table_schema = 'public'
            AND col.table_name = c.relname
            AND col.column_name = 'tenant_id'
        )
      ORDER BY c.relname
    `);
    expect(res.rows.length).toBeGreaterThan(0);
    const offenders = res.rows.filter(
      (r) => !r.rls_enabled || !r.rls_forced || r.policy_count === 0,
    );
    expect(offenders, JSON.stringify(offenders)).toHaveLength(0);
  });

  it('tenant table (keyed by id, not tenant_id) is also RLS-protected', async () => {
    const res = await admin.query(`
      SELECT relrowsecurity, relforcerowsecurity
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relname = 'tenant'
    `);
    expect(res.rows[0]).toEqual({
      relrowsecurity: true,
      relforcerowsecurity: true,
    });
  });

  it('append-only tables hold no UPDATE or DELETE grant for app_role', async () => {
    // Mutability class AO (spec §1.5): the absence of the grant is the
    // enforcement, so this asserts on privileges rather than on behaviour.
    const appendOnly = ['audit_event'];
    const res = await admin.query(
      `SELECT table_name, privilege_type
         FROM information_schema.role_table_grants
        WHERE grantee = 'app_role'
          AND table_schema = 'public'
          AND table_name = ANY($1)
          AND privilege_type IN ('UPDATE', 'DELETE')`,
      [appendOnly],
    );
    expect(res.rows, JSON.stringify(res.rows)).toHaveLength(0);
  });

  it('app_role grants match the allowlist exactly', async () => {
    // Least privilege, checked mechanically: a migration that widens a grant
    // fails here until the widening is justified and recorded.
    const expected: Record<string, string[]> = {
      tenant: ['SELECT'],
      tenant_domain: ['SELECT'],
      location: ['INSERT', 'SELECT', 'UPDATE'],
      audit_event: ['INSERT', 'SELECT'],
      customer: ['INSERT', 'SELECT', 'UPDATE'],
      customer_identifier: ['INSERT', 'SELECT', 'UPDATE'],
      otp_challenge: ['INSERT', 'SELECT', 'UPDATE'],
      capability: ['SELECT'],
      role: ['SELECT'],
      role_capability: ['SELECT'],
      staff_user: ['INSERT', 'SELECT', 'UPDATE'],
      staff_credential: ['INSERT', 'SELECT', 'UPDATE'],
      staff_role: ['DELETE', 'INSERT', 'SELECT'],
      staff_invite: ['INSERT', 'SELECT', 'UPDATE'],
      session: ['INSERT', 'SELECT', 'UPDATE'],
    };
    const res = await admin.query(`
      SELECT table_name, privilege_type
      FROM information_schema.role_table_grants
      WHERE grantee = 'app_role' AND table_schema = 'public'
    `);
    const actual: Record<string, string[]> = {};
    for (const row of res.rows) {
      (actual[row.table_name] ??= []).push(row.privilege_type);
    }
    for (const table of Object.keys(actual)) actual[table].sort();
    expect(actual).toEqual(expected);
  });
});
