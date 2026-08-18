import { Inject, Injectable } from '@nestjs/common';
import { Kysely, sql } from 'kysely';
import { DB } from '../database/schema';

const CACHE_TTL_MS = 60_000;

interface CacheEntry {
  tenantId: string;
  expiresAt: number;
}

/**
 * Public (unauthenticated) routes carry no token: the tenant resolves from the
 * request Host via tenant_domain (backend spec §1.3.3). Runs on the app pool
 * WITHOUT tenant context — tenant_domain reads are deliberately unrestricted
 * (see migration 0001).
 */
@Injectable()
export class TenantResolutionService {
  private readonly cache = new Map<string, CacheEntry>();

  constructor(@Inject('APP_DB') private readonly db: Kysely<DB>) {}

  async resolveHost(rawHost: string | undefined): Promise<string | null> {
    if (!rawHost) return null;
    const host = rawHost.split(':')[0].toLowerCase();
    if (!host) return null;

    const cached = this.cache.get(host);
    const now = Date.now();
    if (cached && cached.expiresAt > now) return cached.tenantId;

    const row = await this.db
      .selectFrom('tenant_domain')
      .select('tenant_id')
      .where(sql<boolean>`lower(host) = ${host}`)
      .executeTakeFirst();
    // Negative results are not cached so a newly mapped host resolves at once.
    if (!row) return null;

    this.cache.set(host, { tenantId: row.tenant_id, expiresAt: now + CACHE_TTL_MS });
    return row.tenant_id;
  }
}
