import { hash as argon2Hash } from '@node-rs/argon2';
import { Client } from 'pg';

export interface SeededTenant {
  tenantId: string;
  host: string;
  locationId: string;
  adminId: string;
  adminEmail: string;
  adminPassword: string;
}

/**
 * Creates a tenant with its host mapping, one location, the standard role
 * templates and a bootstrap LMAX admin.
 *
 * Runs as the migration superuser so it bypasses RLS — test fixtures are
 * deliberately set up outside the application's own guard rails, so that what
 * the tests then exercise is the real enforcement path rather than a
 * self-consistent shortcut.
 */
export async function provisionTenant(
  admin: Client,
  host: string,
  name = `Tenant ${host}`,
): Promise<SeededTenant> {
  const adminEmail = `admin@${host}`;
  const adminPassword = 'test-password-12345';

  const tenant = await admin.query(`INSERT INTO tenant (name) VALUES ($1) RETURNING id`, [
    name,
  ]);
  const tenantId: string = tenant.rows[0].id;

  await admin.query(
    `INSERT INTO tenant_domain (tenant_id, host, is_primary) VALUES ($1, $2, true)`,
    [tenantId, host],
  );
  const location = await admin.query(
    `INSERT INTO location (tenant_id, name) VALUES ($1, 'Main') RETURNING id`,
    [tenantId],
  );
  await admin.query(`SELECT provision_tenant_roles($1)`, [tenantId]);

  const staff = await admin.query(
    `INSERT INTO staff_user (tenant_id, kind, email, name, status)
     VALUES ($1, 'LMAX', $2, 'Test Admin', 'ACTIVE') RETURNING id`,
    [tenantId, adminEmail],
  );
  const adminId: string = staff.rows[0].id;
  await admin.query(
    `INSERT INTO staff_credential (staff_user_id, tenant_id, password_hash)
     VALUES ($1, $2, $3)`,
    [adminId, tenantId, await argon2Hash(adminPassword)],
  );
  await admin.query(
    `INSERT INTO staff_role (staff_user_id, role_id, tenant_id, location_ids)
     SELECT $1, r.id, $2, ARRAY[$3::uuid]
     FROM role r WHERE r.tenant_id = $2 AND r.key = 'LMAX_ADMIN'`,
    [adminId, tenantId, location.rows[0].id],
  );

  return {
    tenantId,
    host,
    locationId: location.rows[0].id,
    adminId,
    adminEmail,
    adminPassword,
  };
}

/** Marks a staff account's MFA as already enrolled with a known secret. */
export async function setMfaSecret(
  admin: Client,
  staffUserId: string,
  secret: string,
  enrolled: boolean,
): Promise<void> {
  await admin.query(
    `UPDATE staff_credential
        SET totp_secret_ref = $2, mfa_enrolled_at = $3
      WHERE staff_user_id = $1`,
    [staffUserId, `inline:${secret}`, enrolled ? new Date() : null],
  );
}
