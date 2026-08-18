import { Global, Inject, Module, OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Kysely, PostgresDialect } from 'kysely';
import { Pool, types } from 'pg';
import { DB } from './schema';
import { UnitOfWork } from './unit-of-work';

export const APP_POOL = 'APP_POOL';
export const SUPERADMIN_POOL = 'SUPERADMIN_POOL';
export const APP_DB = 'APP_DB';
export const SUPERADMIN_DB = 'SUPERADMIN_DB';

// int8 (BIGINT — including every *_paise money column) arrives as a string from
// the driver; convert to number at the boundary with a hard range assertion
// (backend spec §1.6). A JavaScript BigInt must never reach a serializer.
types.setTypeParser(types.builtins.INT8, (value: string): number => {
  const n = Number(value);
  if (!Number.isSafeInteger(n)) {
    throw new Error(`int8 value outside JS safe integer range: ${value}`);
  }
  return n;
});

/**
 * Two pools, two database roles (backend spec §1.3):
 *  - APP_*: lmax_app, RLS-constrained; all tenant-scoped work.
 *  - SUPERADMIN_*: lmax_superadmin, BYPASSRLS; only the /v1/super-admin
 *    surface may inject these, and cross-tenant access always takes an
 *    explicit tenant_id parameter.
 */
@Global()
@Module({
  providers: [
    {
      provide: APP_POOL,
      inject: [ConfigService],
      useFactory: (config: ConfigService): Pool =>
        new Pool({ connectionString: config.getOrThrow('DATABASE_URL_APP') }),
    },
    {
      provide: SUPERADMIN_POOL,
      inject: [ConfigService],
      useFactory: (config: ConfigService): Pool =>
        new Pool({
          connectionString: config.getOrThrow('DATABASE_URL_SUPERADMIN'),
        }),
    },
    {
      provide: APP_DB,
      inject: [APP_POOL],
      useFactory: (pool: Pool): Kysely<DB> =>
        new Kysely<DB>({ dialect: new PostgresDialect({ pool }) }),
    },
    {
      provide: SUPERADMIN_DB,
      inject: [SUPERADMIN_POOL],
      useFactory: (pool: Pool): Kysely<DB> =>
        new Kysely<DB>({ dialect: new PostgresDialect({ pool }) }),
    },
    UnitOfWork,
  ],
  exports: [APP_POOL, SUPERADMIN_POOL, APP_DB, SUPERADMIN_DB, UnitOfWork],
})
export class DatabaseModule implements OnApplicationShutdown {
  constructor(
    @Inject(APP_DB) private readonly appDb: Kysely<DB>,
    @Inject(SUPERADMIN_DB) private readonly superadminDb: Kysely<DB>,
  ) {}

  async onApplicationShutdown(): Promise<void> {
    await this.appDb.destroy();
    await this.superadminDb.destroy();
  }
}
