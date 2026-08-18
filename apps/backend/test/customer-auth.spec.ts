import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Client } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/bootstrap';
import { LogMessagingAdapter } from '../src/core/messaging/log-messaging.adapter';
import { provisionTenant, SeededTenant } from './helpers/seed';
import { MIGRATE_URL } from './helpers/test-db';

const HOST = 'customer-auth.test';

describe('customer authentication', () => {
  let app: INestApplication;
  let admin: Client;
  let messaging: LogMessagingAdapter;
  let tenant: SeededTenant;

  /** Requests a code and reads it from the captured outbound message. */
  async function getOtp(identifier: string, kind: 'PHONE' | 'EMAIL' = 'PHONE') {
    await request(app.getHttpServer())
      .post('/v1/auth/otp/request')
      .set('Host', HOST)
      .send({ kind, identifier })
      .expect(200);
    const message = messaging.lastMessageTo(identifier);
    expect(message).toBeDefined();
    return message!.data.code;
  }

  async function login(identifier: string, kind: 'PHONE' | 'EMAIL' = 'PHONE') {
    const code = await getOtp(identifier, kind);
    const res = await request(app.getHttpServer())
      .post('/v1/auth/otp/verify')
      .set('Host', HOST)
      .send({ kind, identifier, code })
      .expect(200);
    return res.body as {
      access_token: string;
      refresh_token: string;
      is_new_account: boolean;
    };
  }

  beforeAll(async () => {
    admin = new Client({ connectionString: MIGRATE_URL });
    await admin.connect();
    tenant = await provisionTenant(admin, HOST);

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = configureApp(moduleRef.createNestApplication());
    await app.init();
    messaging = app.get(LogMessagingAdapter);
  });

  afterAll(async () => {
    await app.close();
    await admin.end();
  });

  it('provisions the account on first successful verify (signup = login)', async () => {
    const identifier = '+919000000001';
    const first = await login(identifier);
    expect(first.is_new_account).toBe(true);
    expect(first.access_token).toBeTruthy();

    const rows = await admin.query(
      `SELECT c.id, ci.verified_at, ci.is_primary
         FROM customer c JOIN customer_identifier ci ON ci.customer_id = c.id
        WHERE ci.value = $1 AND c.tenant_id = $2`,
      [identifier, tenant.tenantId],
    );
    expect(rows.rowCount).toBe(1);
    expect(rows.rows[0].verified_at).not.toBeNull();
    expect(rows.rows[0].is_primary).toBe(true);
  });

  it('reuses the same account on subsequent logins', async () => {
    const identifier = '+919000000002';
    const first = await login(identifier);
    const second = await login(identifier);
    expect(first.is_new_account).toBe(true);
    expect(second.is_new_account).toBe(false);

    const count = await admin.query(
      `SELECT count(*)::int AS n FROM customer_identifier WHERE value = $1`,
      [identifier],
    );
    expect(count.rows[0].n).toBe(1);
  });

  it('never returns the OTP code in the API response', async () => {
    const res = await request(app.getHttpServer())
      .post('/v1/auth/otp/request')
      .set('Host', HOST)
      .send({ kind: 'PHONE', identifier: '+919000000003' })
      .expect(200);
    expect(JSON.stringify(res.body)).not.toContain(
      messaging.lastMessageTo('+919000000003')!.data.code,
    );
    expect(res.body).toEqual({ expires_in: expect.any(Number) });
  });

  it('rejects a wrong code and burns the challenge after the attempt cap', async () => {
    const identifier = '+919000000004';
    await getOtp(identifier);

    for (let i = 0; i < 5; i++) {
      const res = await request(app.getHttpServer())
        .post('/v1/auth/otp/verify')
        .set('Host', HOST)
        .send({ kind: 'PHONE', identifier, code: '000000' })
        .expect(400);
      expect(res.body.error.code).toBe('OTP_INVALID');
    }

    const challenge = await admin.query(
      `SELECT attempts, consumed_at FROM otp_challenge
        WHERE identifier_value = $1 ORDER BY created_at DESC LIMIT 1`,
      [identifier],
    );
    expect(challenge.rows[0].attempts).toBe(5);
    // Spent budget consumes the challenge, so a later correct guess is useless.
    expect(challenge.rows[0].consumed_at).not.toBeNull();
  });

  it('rate limits OTP requests per identifier (ACC-002)', async () => {
    const identifier = '+919000000005';
    for (let i = 0; i < 5; i++) {
      await request(app.getHttpServer())
        .post('/v1/auth/otp/request')
        .set('Host', HOST)
        .send({ kind: 'PHONE', identifier })
        .expect(200);
    }
    const res = await request(app.getHttpServer())
      .post('/v1/auth/otp/request')
      .set('Host', HOST)
      .send({ kind: 'PHONE', identifier })
      .expect(429);
    expect(res.body.error.code).toBe('OTP_RATE_LIMITED');
  });

  it('does not disclose whether an identifier is registered', async () => {
    // Same status and body shape for a brand-new number as for a known one.
    const unknown = await request(app.getHttpServer())
      .post('/v1/auth/otp/request')
      .set('Host', HOST)
      .send({ kind: 'PHONE', identifier: '+919000000099' })
      .expect(200);
    const known = await request(app.getHttpServer())
      .post('/v1/auth/otp/request')
      .set('Host', HOST)
      .send({ kind: 'PHONE', identifier: '+919000000001' })
      .expect(200);
    expect(Object.keys(unknown.body)).toEqual(Object.keys(known.body));
  });

  it('rejects malformed identifiers', async () => {
    const res = await request(app.getHttpServer())
      .post('/v1/auth/otp/request')
      .set('Host', HOST)
      .send({ kind: 'PHONE', identifier: '9876543210' })
      .expect(400);
    expect(res.body.error.code).toBe('IDENTIFIER_INVALID');
  });

  it('requires a token for /v1/me and returns the profile with one', async () => {
    const anon = await request(app.getHttpServer())
      .get('/v1/me')
      .set('Host', HOST)
      .expect(401);
    expect(anon.body.error.code).toBe('UNAUTHENTICATED');

    const tokens = await login('+919000000006');
    const me = await request(app.getHttpServer())
      .get('/v1/me')
      .set('Host', HOST)
      .set('Authorization', `Bearer ${tokens.access_token}`)
      .expect(200);
    expect(me.body).toMatchObject({ status: 'ACTIVE', display_name: null });

    const patched = await request(app.getHttpServer())
      .patch('/v1/me')
      .set('Host', HOST)
      .set('Authorization', `Bearer ${tokens.access_token}`)
      .send({ display_name: 'Asha' })
      .expect(200);
    expect(patched.body.display_name).toBe('Asha');
  });

  it('rejects unknown fields on the request body', async () => {
    const tokens = await login('+919000000007');
    const res = await request(app.getHttpServer())
      .patch('/v1/me')
      .set('Host', HOST)
      .set('Authorization', `Bearer ${tokens.access_token}`)
      .send({ display_name: 'X', status: 'ADMIN' })
      .expect(400);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
  });

  it('lists sessions and revokes one immediately (ACC-006)', async () => {
    const identifier = '+919000000008';
    const first = await login(identifier);
    const second = await login(identifier);

    const list = await request(app.getHttpServer())
      .get('/v1/me/sessions')
      .set('Host', HOST)
      .set('Authorization', `Bearer ${second.access_token}`)
      .expect(200);
    expect(list.body.length).toBe(2);
    const other = list.body.find((s: { is_current: boolean }) => !s.is_current);

    await request(app.getHttpServer())
      .delete(`/v1/me/sessions/${other.id}`)
      .set('Host', HOST)
      .set('Authorization', `Bearer ${second.access_token}`)
      .expect(204);

    // The revoked session's access token stops working at once, not when it
    // expires — the guard checks session state per request.
    const afterRevoke = await request(app.getHttpServer())
      .get('/v1/me')
      .set('Host', HOST)
      .set('Authorization', `Bearer ${first.access_token}`)
      .expect(401);
    expect(afterRevoke.body.error.code).toBe('SESSION_INVALID');
  });

  it("cannot revoke another customer's session", async () => {
    const victim = await login('+919000000009');
    const attacker = await login('+919000000010');

    const victimSessions = await request(app.getHttpServer())
      .get('/v1/me/sessions')
      .set('Host', HOST)
      .set('Authorization', `Bearer ${victim.access_token}`)
      .expect(200);

    // 404, not 403: the response must not confirm that the id exists.
    const res = await request(app.getHttpServer())
      .delete(`/v1/me/sessions/${victimSessions.body[0].id}`)
      .set('Host', HOST)
      .set('Authorization', `Bearer ${attacker.access_token}`)
      .expect(404);
    expect(res.body.error.code).toBe('NOT_FOUND');

    await request(app.getHttpServer())
      .get('/v1/me')
      .set('Host', HOST)
      .set('Authorization', `Bearer ${victim.access_token}`)
      .expect(200);
  });

  it('rotates refresh tokens and treats reuse as theft', async () => {
    const tokens = await login('+919000000011');

    const rotated = await request(app.getHttpServer())
      .post('/v1/auth/refresh')
      .set('Host', HOST)
      .send({ refresh_token: tokens.refresh_token })
      .expect(200);
    expect(rotated.body.refresh_token).not.toBe(tokens.refresh_token);

    // Replaying the consumed token cannot be distinguished from a thief using
    // it, so every session for the principal is revoked.
    const reuse = await request(app.getHttpServer())
      .post('/v1/auth/refresh')
      .set('Host', HOST)
      .send({ refresh_token: tokens.refresh_token })
      .expect(401);
    expect(reuse.body.error.code).toBe('REFRESH_REUSED');

    const afterBreach = await request(app.getHttpServer())
      .post('/v1/auth/refresh')
      .set('Host', HOST)
      .send({ refresh_token: rotated.body.refresh_token })
      .expect(401);
    expect(afterBreach.body.error.code).toBe('REFRESH_INVALID');
  });

  it('logout revokes the current session', async () => {
    const tokens = await login('+919000000012');
    await request(app.getHttpServer())
      .post('/v1/auth/logout')
      .set('Host', HOST)
      .set('Authorization', `Bearer ${tokens.access_token}`)
      .expect(204);

    await request(app.getHttpServer())
      .get('/v1/me')
      .set('Host', HOST)
      .set('Authorization', `Bearer ${tokens.access_token}`)
      .expect(401);
  });
});
