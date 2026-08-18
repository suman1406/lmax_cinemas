import { Kysely, PostgresDialect, sql } from 'kysely';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DB } from '../src/core/database/schema';
import { UnitOfWork } from '../src/core/database/unit-of-work';
import { APP_URL, MIGRATE_URL, SUPERADMIN_URL } from './helpers/test-db';

/**
 * Proves tenant isolation at the DATABASE, not the service layer: every
 * assertion here runs raw queries as the lmax_app role, deliberately bypassing
 * anything the application could get wrong (backend spec §1.3, PRD §3.2).
 */
describe('row level security', () => {
  let adminPool: Pool;
  let appPool: Pool;
  let appDb: Kysely<DB>;
  let superPool: Pool;
  let uow: UnitOfWork;

  let tenantA: string;
  let tenantB: string;
  let locA: string;
  let locB: string;

  beforeAll(async () => {
    adminPool = new Pool({ connectionString: MIGRATE_URL });
    appPool = new Pool({ connectionString: APP_URL });
    appDb = new Kysely<DB>({ dialect: new PostgresDialect({ pool: appPool }) });
    superPool = new Pool({ connectionString: SUPERADMIN_URL });
    uow = new UnitOfWork(appDb);

    // Seed as superuser (bypasses RLS entirely).
    const a = await adminPool.query(
      `INSERT INTO tenant (name) VALUES ('Tenant A') RETURNING id`,
    );
    const b = await adminPool.query(
      `INSERT INTO tenant (name) VALUES ('Tenant B') RETURNING id`,
    );
    tenantA = a.rows[0].id;
    tenantB = b.rows[0].id;
    const la = await adminPool.query(
      `INSERT INTO location (tenant_id, name) VALUES ($1, 'A Multiplex') RETURNING id`,
      [tenantA],
    );
    const lb = await adminPool.query(
      `INSERT INTO location (tenant_id, name) VALUES ($1, 'B Multiplex') RETURNING id`,
      [tenantB],
    );
    locA = la.rows[0].id;
    locB = lb.rows[0].id;
  });

  afterAll(async () => {
    await appDb.destroy(); // destroys appPool
    await superPool.end();
    await adminPool.end();
  });

  it('fails closed: no tenant context yields zero rows', async () => {
    const rows = await appDb.selectFrom('location').selectAll().execute();
    expect(rows).toHaveLength(0);
  });

  it('tenant A sees only its own locations', async () => {
    const rows = await uow.withTenant({ tenantId: tenantA }, (trx) =>
      trx.selectFrom('location').select(['id', 'name']).execute(),
    );
    expect(rows.map((r) => r.id)).toEqual([locA]);
  });

  it("lookup of another tenant's row by id returns nothing (probing-safe)", async () => {
    const row = await uow.withTenant({ tenantId: tenantA }, (trx) =>
      trx
        .selectFrom('location')
        .selectAll()
        .where('id', '=', locB)
        .executeTakeFirst(),
    );
    expect(row).toBeUndefined();
  });

  it('cross-tenant INSERT is rejected by WITH CHECK', async () => {
    await expect(
      uow.withTenant({ tenantId: tenantA }, (trx) =>
        trx
          .insertInto('location')
          .values({ tenant_id: tenantB, name: 'smuggled' })
          .execute(),
      ),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('cross-tenant UPDATE touches zero rows', async () => {
    const result = await uow.withTenant({ tenantId: tenantA }, (trx) =>
      trx
        .updateTable('location')
        .set({ name: 'defaced' })
        .where('id', '=', locB)
        .executeTakeFirst(),
    );
    expect(result.numUpdatedRows).toBe(0n);
    const intact = await adminPool.query(
      `SELECT name FROM location WHERE id = $1`,
      [locB],
    );
    expect(intact.rows[0].name).toBe('B Multiplex');
  });

  it('tenant table: an app principal sees exactly its own tenant row', async () => {
    const rows = await uow.withTenant({ tenantId: tenantA }, (trx) =>
      trx.selectFrom('tenant').select('id').execute(),
    );
    expect(rows.map((r) => r.id)).toEqual([tenantA]);
  });

  it('app_role cannot write tenant_domain (no grant)', async () => {
    await expect(
      uow.withTenant({ tenantId: tenantA }, (trx) =>
        trx
          .insertInto('tenant_domain')
          .values({ tenant_id: tenantA, host: 'evil.example' })
          .execute(),
      ),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('superadmin role (BYPASSRLS) reads across tenants', async () => {
    const res = await superPool.query(
      `SELECT id FROM location WHERE id = ANY($1::uuid[]) ORDER BY id`,
      [[locA, locB]],
    );
    expect(res.rows).toHaveLength(2);
  });

  it('app_has_location_access: unrestricted without setting, scoped with it', async () => {
    const client = await adminPool.connect();
    try {
      await client.query('BEGIN');
      const unrestricted = await client.query(
        `SELECT app_has_location_access($1) AS ok`,
        [locB],
      );
      expect(unrestricted.rows[0].ok).toBe(true);

      await client.query(`SELECT set_config('app.location_ids', $1, true)`, [locA]);
      const inScope = await client.query(
        `SELECT app_has_location_access($1) AS ok`,
        [locA],
      );
      const outOfScope = await client.query(
        `SELECT app_has_location_access($1) AS ok`,
        [locB],
      );
      expect(inScope.rows[0].ok).toBe(true);
      expect(outOfScope.rows[0].ok).toBe(false);
      await client.query('ROLLBACK');
    } finally {
      client.release();
    }
  });

  it('SET LOCAL context dies with the transaction (no pool leakage)', async () => {
    await uow.withTenant({ tenantId: tenantA }, (trx) =>
      sql`SELECT 1`.execute(trx),
    );
    // Same pool, new query outside any tenant transaction: fail closed again.
    const rows = await appDb.selectFrom('location').selectAll().execute();
    expect(rows).toHaveLength(0);
  });
});
