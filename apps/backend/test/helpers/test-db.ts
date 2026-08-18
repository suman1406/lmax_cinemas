/** Connection URLs for the dedicated test database (created by global-setup). */
export const TEST_DB_NAME = 'lmax_test';

const HOST = process.env.TEST_DB_HOST ?? 'localhost';
const PORT = process.env.TEST_DB_PORT ?? '5432';

/** Superuser connection to the maintenance DB — create/drop the test DB. */
export const ADMIN_URL = `postgres://postgres:postgres@${HOST}:${PORT}/postgres`;
/** Superuser connection to the test DB — migrations and seed data (bypasses RLS). */
export const MIGRATE_URL = `postgres://postgres:postgres@${HOST}:${PORT}/${TEST_DB_NAME}`;
/** RLS-constrained application role. */
export const APP_URL = `postgres://lmax_app:lmax_app@${HOST}:${PORT}/${TEST_DB_NAME}`;
/** BYPASSRLS super-admin role. */
export const SUPERADMIN_URL = `postgres://lmax_superadmin:lmax_superadmin@${HOST}:${PORT}/${TEST_DB_NAME}`;
