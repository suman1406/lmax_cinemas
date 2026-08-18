import { Inject, Injectable } from '@nestjs/common';
import { Kysely, sql, Transaction } from 'kysely';
import { currentContext } from '../context/request-context';
import { DB } from './schema';

export const APP_DB_TOKEN = 'APP_DB';

export interface TenantContext {
  tenantId: string;
  /** Set only for location-scoped personas (counter staff, validator, theater manager). */
  locationIds?: readonly string[];
}

/**
 * Every tenant-scoped data access runs inside a transaction opened here, with
 * RLS context applied via set_config(..., is_local => true) — the SET LOCAL of
 * backend spec §1.3.2. The setting dies with the transaction, so pooled
 * connections can never leak tenant context between requests.
 *
 * There is deliberately no way to run a tenant-scoped query outside this
 * wrapper: repositories take the Transaction<DB> handle as an argument.
 */
@Injectable()
export class UnitOfWork {
  constructor(@Inject(APP_DB_TOKEN) private readonly db: Kysely<DB>) {}

  async withTenant<T>(
    ctx: TenantContext,
    fn: (trx: Transaction<DB>) => Promise<T>,
  ): Promise<T> {
    if (!ctx.tenantId) {
      throw new Error('withTenant requires a tenantId');
    }
    return this.db.transaction().execute(async (trx) => {
      await sql`SELECT set_config('app.tenant_id', ${ctx.tenantId}, true)`.execute(
        trx,
      );
      if (ctx.locationIds?.length) {
        await sql`SELECT set_config('app.location_ids', ${ctx.locationIds.join(',')}, true)`.execute(
          trx,
        );
      }
      return fn(trx);
    });
  }

  /**
   * Runs inside the tenant established for this request — resolved from the
   * request host on public routes, or from token claims once authenticated.
   * Throws rather than falling back to an unscoped query if no tenant was
   * established.
   */
  async withCurrentTenant<T>(fn: (trx: Transaction<DB>) => Promise<T>): Promise<T> {
    const ctx = currentContext();
    if (!ctx?.tenantId) {
      throw new Error('No tenant context established for this request');
    }
    return this.withTenant({ tenantId: ctx.tenantId, locationIds: ctx.locationIds }, fn);
  }
}
