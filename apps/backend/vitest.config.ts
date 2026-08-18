import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';
import { APP_URL, SUPERADMIN_URL } from './test/helpers/test-db';

export default defineConfig({
  test: {
    include: ['test/**/*.spec.ts'],
    globalSetup: ['test/global-setup.ts'],
    hookTimeout: 120_000,
    testTimeout: 30_000,
    pool: 'forks',
    // All spec files share one migrated test database; run files serially so
    // seed data and RLS assertions never interleave.
    fileParallelism: false,
    // Applied before any test module is imported. This matters because
    // ConfigModule.forRoot() reads the environment when AppModule is first
    // imported — setting these inside a beforeAll would be too late, and the
    // suite would silently run against the developer database.
    env: {
      NODE_ENV: 'test',
      DATABASE_URL_APP: APP_URL,
      DATABASE_URL_SUPERADMIN: SUPERADMIN_URL,
      // Disable the resend cooldown so the hourly OTP cap is what the abuse
      // test actually exercises; both controls otherwise raise the same code.
      OTP_MIN_RESEND_SECONDS: '0',
    },
  },
  plugins: [
    // esbuild (vitest's default) cannot emit decorator metadata, which Nest DI
    // depends on for constructor injection — SWC can.
    swc.vite({
      jsc: {
        parser: { syntax: 'typescript', decorators: true },
        transform: { legacyDecorator: true, decoratorMetadata: true },
        target: 'es2022',
      },
    }),
  ],
});
