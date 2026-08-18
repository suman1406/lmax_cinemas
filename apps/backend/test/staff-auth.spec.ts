import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { generateSync } from 'otplib';
import { Client } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/bootstrap';
import { LogMessagingAdapter } from '../src/core/messaging/log-messaging.adapter';
import { provisionTenant, SeededTenant } from './helpers/seed';
import { MIGRATE_URL } from './helpers/test-db';

const HOST = 'staff-auth.test';

describe('staff authentication and RBAC', () => {
  let app: INestApplication;
  let admin: Client;
  let messaging: LogMessagingAdapter;
  let tenant: SeededTenant;
  let adminAccess: string;

  const http = () => request(app.getHttpServer());

  /** Completes the full password + TOTP dance and returns an access token. */
  async function loginAdminWithMfa(): Promise<string> {
    const login = await http()
      .post('/v1/ops/auth/login')
      .set('Host', HOST)
      .send({ email: tenant.adminEmail, password: tenant.adminPassword })
      .expect(200);

    if (login.body.mfa_required === false) return login.body.access_token;

    let challenge: string = login.body.challenge_token;
    let secret: string;

    if (login.body.mfa_step === 'ENROLL') {
      const enroll = await http()
        .post('/v1/ops/auth/mfa/enroll')
        .set('Host', HOST)
        .set('Authorization', `Bearer ${challenge}`)
        .expect(200);
      secret = enroll.body.secret;
    } else {
      const row = await admin.query(
        `SELECT totp_secret_ref FROM staff_credential WHERE staff_user_id = $1`,
        [tenant.adminId],
      );
      secret = String(row.rows[0].totp_secret_ref).replace('inline:', '');
    }

    const verified = await http()
      .post('/v1/ops/auth/mfa/verify')
      .set('Host', HOST)
      .set('Authorization', `Bearer ${challenge}`)
      .send({ code: generateSync({ secret }) })
      .expect(200);
    return verified.body.access_token;
  }

  /** Invites a staff member with the given role and completes the invite. */
  async function createStaff(email: string, roleKey: string) {
    const password = 'invited-password-123';
    await http()
      .post('/v1/ops/staff/invite')
      .set('Host', HOST)
      .set('Authorization', `Bearer ${adminAccess}`)
      .send({ email, name: 'Invited Person', role_key: roleKey })
      .expect(201);

    const token = messaging.lastMessageTo(email)!.data.token;
    await http()
      .post('/v1/ops/auth/invite/accept')
      .set('Host', HOST)
      .send({ token, password })
      .expect(200);

    const login = await http()
      .post('/v1/ops/auth/login')
      .set('Host', HOST)
      .send({ email, password })
      .expect(200);
    return { email, password, login: login.body };
  }

  beforeAll(async () => {
    admin = new Client({ connectionString: MIGRATE_URL });
    await admin.connect();
    tenant = await provisionTenant(admin, HOST);

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = configureApp(moduleRef.createNestApplication());
    await app.init();
    messaging = app.get(LogMessagingAdapter);
    adminAccess = await loginAdminWithMfa();
  });

  afterAll(async () => {
    await app.close();
    await admin.end();
  });

  it('has no staff signup route (ACC-004)', async () => {
    for (const path of ['/v1/ops/auth/signup', '/v1/ops/auth/register']) {
      await http().post(path).set('Host', HOST).send({ email: 'x@y.z' }).expect(404);
    }
  });

  it('requires MFA for an MFA-flagged role and issues tokens only after TOTP', async () => {
    const login = await http()
      .post('/v1/ops/auth/login')
      .set('Host', HOST)
      .send({ email: tenant.adminEmail, password: tenant.adminPassword })
      .expect(200);

    // Password alone yields a challenge, never a usable session.
    expect(login.body.mfa_required).toBe(true);
    expect(login.body.mfa_step).toBe('VERIFY');
    expect(login.body.access_token).toBeUndefined();

    // The challenge token must not open ordinary staff routes.
    const misuse = await http()
      .get('/v1/ops/auth/me')
      .set('Host', HOST)
      .set('Authorization', `Bearer ${login.body.challenge_token}`)
      .expect(401);
    expect(misuse.body.error.code).toBe('UNAUTHENTICATED');

    const secretRow = await admin.query(
      `SELECT totp_secret_ref FROM staff_credential WHERE staff_user_id = $1`,
      [tenant.adminId],
    );
    const secret = String(secretRow.rows[0].totp_secret_ref).replace('inline:', '');

    const wrong = await http()
      .post('/v1/ops/auth/mfa/verify')
      .set('Host', HOST)
      .set('Authorization', `Bearer ${login.body.challenge_token}`)
      .send({ code: '000000' })
      .expect(401);
    expect(wrong.body.error.code).toBe('INVALID_CREDENTIALS');

    const ok = await http()
      .post('/v1/ops/auth/mfa/verify')
      .set('Host', HOST)
      .set('Authorization', `Bearer ${login.body.challenge_token}`)
      .send({ code: generateSync({ secret }) })
      .expect(200);
    expect(ok.body.access_token).toBeTruthy();
  });

  it('returns one indistinguishable error for unknown email and wrong password', async () => {
    const unknown = await http()
      .post('/v1/ops/auth/login')
      .set('Host', HOST)
      .send({ email: 'nobody@staff-auth.test', password: 'whatever-123456' })
      .expect(401);
    const wrongPassword = await http()
      .post('/v1/ops/auth/login')
      .set('Host', HOST)
      .send({ email: tenant.adminEmail, password: 'wrong-password-123' })
      .expect(401);

    // Correlation ids differ per request by design, so compare the parts a
    // caller could use to tell the two cases apart.
    expect(unknown.body.error.code).toBe('INVALID_CREDENTIALS');
    expect(wrongPassword.body.error.code).toBe(unknown.body.error.code);
    expect(wrongPassword.body.error.message).toBe(unknown.body.error.message);
    expect(unknown.status).toBe(wrongPassword.status);
  });

  it('exposes roles, locations and capabilities on /me (ACC-003)', async () => {
    const me = await http()
      .get('/v1/ops/auth/me')
      .set('Host', HOST)
      .set('Authorization', `Bearer ${adminAccess}`)
      .expect(200);

    expect(me.body.email).toBe(tenant.adminEmail);
    expect(me.body.tenant_id).toBe(tenant.tenantId);
    expect(me.body.roles[0].key).toBe('LMAX_ADMIN');
    expect(me.body.location_ids).toEqual([tenant.locationId]);
    expect(me.body.capabilities).toContain('staff.manage');
  });

  it('rejects a customer token on an operations route at the audience boundary', async () => {
    // Provision a customer in this tenant.
    await http()
      .post('/v1/auth/otp/request')
      .set('Host', HOST)
      .send({ kind: 'PHONE', identifier: '+919222222222' })
      .expect(200);
    const code = messaging.lastMessageTo('+919222222222')!.data.code;
    const customer = await http()
      .post('/v1/auth/otp/verify')
      .set('Host', HOST)
      .send({ kind: 'PHONE', identifier: '+919222222222', code })
      .expect(200);

    // 401 (audience), not 403 (capability): rejected before capabilities are
    // ever consulted, so a capability misconfiguration cannot widen this.
    const res = await http()
      .get('/v1/ops/staff')
      .set('Host', HOST)
      .set('Authorization', `Bearer ${customer.body.access_token}`)
      .expect(401);
    expect(res.body.error.code).toBe('UNAUTHENTICATED');

    const reverse = await http()
      .get('/v1/me')
      .set('Host', HOST)
      .set('Authorization', `Bearer ${adminAccess}`)
      .expect(401);
    expect(reverse.body.error.code).toBe('UNAUTHENTICATED');
  });

  it('invites, accepts and logs in a counter staff member without MFA', async () => {
    const staff = await createStaff('counter@staff-auth.test', 'COUNTER_STAFF');
    expect(staff.login.mfa_required).toBe(false);
    expect(staff.login.access_token).toBeTruthy();

    const row = await admin.query(
      `SELECT status FROM staff_user WHERE lower(email) = $1`,
      ['counter@staff-auth.test'],
    );
    expect(row.rows[0].status).toBe('ACTIVE');
  });

  it('never returns the invite token in the API response', async () => {
    const email = 'tokencheck@staff-auth.test';
    const res = await http()
      .post('/v1/ops/staff/invite')
      .set('Host', HOST)
      .set('Authorization', `Bearer ${adminAccess}`)
      .send({ email, name: 'Token Check', role_key: 'GATE_VALIDATOR' })
      .expect(201);

    const token = messaging.lastMessageTo(email)!.data.token;
    expect(JSON.stringify(res.body)).not.toContain(token);
  });

  it('rejects a reused or expired invite token', async () => {
    const email = 'reuse@staff-auth.test';
    await http()
      .post('/v1/ops/staff/invite')
      .set('Host', HOST)
      .set('Authorization', `Bearer ${adminAccess}`)
      .send({ email, name: 'Reuse', role_key: 'GATE_VALIDATOR' })
      .expect(201);
    const token = messaging.lastMessageTo(email)!.data.token;

    await http()
      .post('/v1/ops/auth/invite/accept')
      .set('Host', HOST)
      .send({ token, password: 'first-password-123' })
      .expect(200);

    const second = await http()
      .post('/v1/ops/auth/invite/accept')
      .set('Host', HOST)
      .send({ token, password: 'second-password-123' })
      .expect(400);
    expect(second.body.error.code).toBe('INVITE_INVALID');
  });

  it('enforces capabilities: counter staff cannot read the staff directory', async () => {
    const staff = await createStaff('counter2@staff-auth.test', 'COUNTER_STAFF');

    const denied = await http()
      .get('/v1/ops/staff')
      .set('Host', HOST)
      .set('Authorization', `Bearer ${staff.login.access_token}`)
      .expect(403);
    expect(denied.body.error.code).toBe('CAPABILITY_DENIED');

    const invite = await http()
      .post('/v1/ops/staff/invite')
      .set('Host', HOST)
      .set('Authorization', `Bearer ${staff.login.access_token}`)
      .send({ email: 'nope@staff-auth.test', name: 'Nope', role_key: 'COUNTER_STAFF' })
      .expect(403);
    expect(invite.body.error.code).toBe('CAPABILITY_DENIED');

    // The admin holds staff.read and staff.manage, so the same route succeeds.
    await http()
      .get('/v1/ops/staff')
      .set('Host', HOST)
      .set('Authorization', `Bearer ${adminAccess}`)
      .expect(200);
  });

  it('suspending a staff member invalidates their live session immediately', async () => {
    const staff = await createStaff('suspendme@staff-auth.test', 'COUNTER_STAFF');
    const staffToken: string = staff.login.access_token;

    const row = await admin.query(`SELECT id FROM staff_user WHERE lower(email) = $1`, [
      'suspendme@staff-auth.test',
    ]);
    const staffId: string = row.rows[0].id;

    await http()
      .patch(`/v1/ops/staff/${staffId}/suspend`)
      .set('Host', HOST)
      .set('Authorization', `Bearer ${adminAccess}`)
      .send({ reason: 'test suspension' })
      .expect(200);

    // No waiting for token expiry (PRD §12, stolen-device case).
    const after = await http()
      .get('/v1/ops/auth/me')
      .set('Host', HOST)
      .set('Authorization', `Bearer ${staffToken}`)
      .expect(401);
    expect(after.body.error.code).toBe('SESSION_INVALID');

    const relogin = await http()
      .post('/v1/ops/auth/login')
      .set('Host', HOST)
      .send({ email: staff.email, password: staff.password })
      .expect(401);
    expect(relogin.body.error.code).toBe('INVALID_CREDENTIALS');
  });

  it('changing a role takes effect on the next request', async () => {
    const staff = await createStaff('promoteme@staff-auth.test', 'COUNTER_STAFF');
    const token: string = staff.login.access_token;
    const row = await admin.query(`SELECT id FROM staff_user WHERE lower(email) = $1`, [
      'promoteme@staff-auth.test',
    ]);

    await http()
      .get('/v1/ops/staff')
      .set('Host', HOST)
      .set('Authorization', `Bearer ${token}`)
      .expect(403);

    await http()
      .patch(`/v1/ops/staff/${row.rows[0].id}/roles`)
      .set('Host', HOST)
      .set('Authorization', `Bearer ${adminAccess}`)
      .send({ role_key: 'LMAX_FINANCE', location_ids: [] })
      .expect(200);

    // Capabilities are read per request rather than baked into the token, so
    // the existing token reflects the new role without re-authentication.
    await http()
      .get('/v1/ops/staff')
      .set('Host', HOST)
      .set('Authorization', `Bearer ${token}`)
      .expect(403);

    await http()
      .patch(`/v1/ops/staff/${row.rows[0].id}/roles`)
      .set('Host', HOST)
      .set('Authorization', `Bearer ${adminAccess}`)
      .send({ role_key: 'THEATER_MANAGER', location_ids: [tenant.locationId] })
      .expect(200);

    await http()
      .get('/v1/ops/staff')
      .set('Host', HOST)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
  });

  it('writes an unbroken audit chain for privileged actions', async () => {
    const events = await admin.query(
      `SELECT action, actor_id, prev_hash, row_hash
         FROM audit_event WHERE tenant_id = $1 ORDER BY id ASC`,
      [tenant.tenantId],
    );
    const actions = events.rows.map((r) => r.action);
    expect(actions).toContain('staff.invited');
    expect(actions).toContain('staff.suspended');
    expect(actions).toContain('staff.roles.changed');
    expect(actions).toContain('staff.mfa.enrolled');

    // Every row links to its predecessor; the first has no parent.
    expect(events.rows[0].prev_hash).toBeNull();
    for (let i = 1; i < events.rows.length; i++) {
      expect(events.rows[i].prev_hash).toBe(events.rows[i - 1].row_hash);
    }
  });

  it('audit_event rejects UPDATE and DELETE for the application role', async () => {
    const appClient = new Client({
      connectionString: MIGRATE_URL.replace('postgres:postgres', 'lmax_app:lmax_app'),
    });
    await appClient.connect();
    try {
      await expect(
        appClient.query(`UPDATE audit_event SET action = 'tampered'`),
      ).rejects.toMatchObject({ code: '42501' });
      await expect(appClient.query(`DELETE FROM audit_event`)).rejects.toMatchObject({
        code: '42501',
      });
    } finally {
      await appClient.end();
    }
  });
});
