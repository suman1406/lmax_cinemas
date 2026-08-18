import { hash as argon2Hash } from '@node-rs/argon2';
import { Client } from 'pg';

/**
 * Idempotent dev seed:
 *   - one tenant resolvable from http://localhost:3000 (host-based tenant
 *     resolution needs a tenant_domain row)
 *   - one location
 *   - the standard role templates for that tenant
 *   - one bootstrap LMAX admin account
 *
 * The bootstrap admin exists because staff accounts are invite-only (ACC-004)
 * and someone has to send the first invitation. Production does this through
 * super-admin tenant provisioning; this script is the development equivalent.
 * Never run against production.
 */
const DEV_ADMIN_EMAIL = 'admin@lmax.local';
const DEV_ADMIN_PASSWORD = 'dev-password-change-me';

async function seed(): Promise<void> {
  const url =
    process.env.MIGRATIONS_DATABASE_URL ??
    'postgres://postgres:postgres@localhost:5432/lmax';
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    await client.query('BEGIN');

    const existingDomain = await client.query(
      `SELECT tenant_id FROM tenant_domain WHERE lower(host) = 'localhost'`,
    );

    let tenantId: string;
    if (existingDomain.rowCount) {
      tenantId = existingDomain.rows[0].tenant_id;
    } else {
      const tenant = await client.query(
        `INSERT INTO tenant (name) VALUES ('LMAX Cinemas (dev)') RETURNING id`,
      );
      tenantId = tenant.rows[0].id;
      await client.query(
        `INSERT INTO tenant_domain (tenant_id, host, is_primary) VALUES ($1, 'localhost', true)`,
        [tenantId],
      );
      await client.query(
        `INSERT INTO location (tenant_id, name, address)
         VALUES ($1, 'LMAX Demo Multiplex', '{"city": "Hyderabad"}')`,
        [tenantId],
      );
    }

    await client.query(`SELECT provision_tenant_roles($1)`, [tenantId]);

    const existingAdmin = await client.query(
      `SELECT id FROM staff_user WHERE tenant_id = $1 AND lower(email) = $2`,
      [tenantId, DEV_ADMIN_EMAIL],
    );

    if (!existingAdmin.rowCount) {
      const staff = await client.query(
        `INSERT INTO staff_user (tenant_id, kind, email, name, status)
         VALUES ($1, 'LMAX', $2, 'Dev Admin', 'ACTIVE') RETURNING id`,
        [tenantId, DEV_ADMIN_EMAIL],
      );
      const staffId: string = staff.rows[0].id;
      await client.query(
        `INSERT INTO staff_credential (staff_user_id, tenant_id, password_hash)
         VALUES ($1, $2, $3)`,
        [staffId, tenantId, await argon2Hash(DEV_ADMIN_PASSWORD)],
      );
      await client.query(
        `INSERT INTO staff_role (staff_user_id, role_id, tenant_id, location_ids)
         SELECT $1, r.id, $2, ARRAY(SELECT id FROM location WHERE tenant_id = $2)
         FROM role r WHERE r.tenant_id = $2 AND r.key = 'LMAX_ADMIN'`,
        [staffId, tenantId],
      );
      console.log(
        `Seeded dev admin ${DEV_ADMIN_EMAIL} / ${DEV_ADMIN_PASSWORD} (LMAX_ADMIN, MFA required)`,
      );
    }

    await client.query('COMMIT');
    console.log(`Dev tenant ${tenantId} ready with domain 'localhost'.`);
  } catch (e) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    await client.end();
  }
}

seed().catch((err: Error) => {
  console.error(err.message);
  process.exit(1);
});
