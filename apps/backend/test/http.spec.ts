import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Client } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/bootstrap';
import { MIGRATE_URL } from './helpers/test-db';

/**
 * HTTP pipeline smoke tests against the exact production wiring:
 * correlation id, host-based tenant resolution, uniform error envelope.
 */
describe('HTTP pipeline', () => {
  let app: INestApplication;

  beforeAll(async () => {
    // Test database URLs come from vitest.config.ts `test.env`, which is
    // applied before this module is imported.
    const admin = new Client({ connectionString: MIGRATE_URL });
    await admin.connect();
    try {
      const existing = await admin.query(
        `SELECT 1 FROM tenant_domain WHERE lower(host) = 'testhost.example'`,
      );
      if (!existing.rowCount) {
        const t = await admin.query(
          `INSERT INTO tenant (name) VALUES ('HTTP Tenant') RETURNING id`,
        );
        await admin.query(
          `INSERT INTO tenant_domain (tenant_id, host) VALUES ($1, 'testhost.example')`,
          [t.rows[0].id],
        );
      }
    } finally {
      await admin.end();
    }

    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = configureApp(moduleRef.createNestApplication());
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('GET /health returns ok and a generated correlation id', async () => {
    const res = await request(app.getHttpServer()).get('/health').expect(200);
    expect(res.body).toEqual({ status: 'ok' });
    expect(res.headers['x-correlation-id']).toBeTruthy();
  });

  it('echoes a caller-supplied correlation id', async () => {
    const res = await request(app.getHttpServer())
      .get('/health')
      .set('x-correlation-id', 'test-correlation-0001')
      .expect(200);
    expect(res.headers['x-correlation-id']).toBe('test-correlation-0001');
  });

  it('rejects an unknown host on /v1 before routing', async () => {
    const res = await request(app.getHttpServer())
      .get('/v1/anything')
      .set('Host', 'unknown.example')
      .expect(404);
    expect(res.body.error.code).toBe('TENANT_UNKNOWN_HOST');
    expect(res.body.error.correlation_id).toBeTruthy();
  });

  it('passes a known host through to routing (route miss = plain 404 envelope)', async () => {
    const res = await request(app.getHttpServer())
      .get('/v1/anything')
      .set('Host', 'testhost.example')
      .expect(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
  });
});
