import { Client } from 'pg';
import { migrate } from '../scripts/migrate';
import { ADMIN_URL, MIGRATE_URL, TEST_DB_NAME } from './helpers/test-db';

/**
 * Runs once per vitest invocation: recreate the test database from scratch and
 * apply every migration. Tests therefore always run against the exact schema,
 * policies, and grants that production migrations produce.
 */
export default async function setup(): Promise<void> {
  const admin = new Client({ connectionString: ADMIN_URL });
  await admin.connect();
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB_NAME} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${TEST_DB_NAME}`);
  } finally {
    await admin.end();
  }
  await migrate(MIGRATE_URL);
}
