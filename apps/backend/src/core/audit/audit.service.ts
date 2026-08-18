import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { Transaction, sql } from 'kysely';
import { currentContext } from '../context/request-context';
import { DB } from '../database/schema';

export interface AuditInput {
  tenantId: string;
  actorType: 'CUSTOMER' | 'STAFF' | 'DEVICE' | 'SO' | 'SYSTEM';
  actorId?: string | null;
  entityType: string;
  entityId?: string | null;
  action: string;
  before?: unknown;
  after?: unknown;
  reason?: string | null;
  locationId?: string | null;
  supportSessionId?: string | null;
}

/** Stable serialisation: key order must not change the hash. */
function canonical(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
}

/**
 * Appends audit events (PRD §8.2, §14: every privileged action is attributable).
 *
 * Always called with the caller's transaction, so the audit row commits or
 * rolls back with the change it describes (spec §4.1). An audited action can
 * never succeed without its audit record, and a rolled-back attempt leaves no
 * misleading trail.
 *
 * Rows form a per-tenant hash chain: each carries the previous row's hash, and
 * its own hash covers that link. Editing or deleting a row out of band breaks
 * every later link, which makes tampering detectable. The table has no UPDATE
 * or DELETE grant, so the chain is a second line of defence rather than the
 * only one.
 */
@Injectable()
export class AuditService {
  async record(trx: Transaction<DB>, input: AuditInput): Promise<string> {
    // Serialise chain appends per tenant. Without this, two concurrent writers
    // could read the same head and both link to it, forking the chain. The lock
    // is transaction-scoped and released on commit.
    await sql`SELECT pg_advisory_xact_lock(hashtext(${'audit:' + input.tenantId}))`.execute(
      trx,
    );

    const head = await trx
      .selectFrom('audit_event')
      .select('row_hash')
      .where('tenant_id', '=', input.tenantId)
      .orderBy('id', 'desc')
      .limit(1)
      .executeTakeFirst();

    const prevHash = head?.row_hash ?? null;
    const correlationId = currentContext()?.correlationId ?? null;

    const payload = {
      tenant_id: input.tenantId,
      actor_type: input.actorType,
      actor_id: input.actorId ?? null,
      entity_type: input.entityType,
      entity_id: input.entityId ?? null,
      action: input.action,
      before: input.before ?? null,
      after: input.after ?? null,
      reason: input.reason ?? null,
      location_id: input.locationId ?? null,
      support_session_id: input.supportSessionId ?? null,
      correlation_id: correlationId,
    };
    const rowHash = createHash('sha256')
      .update(`${prevHash ?? ''}|${canonical(payload)}`)
      .digest('hex');

    const inserted = await trx
      .insertInto('audit_event')
      .values({
        ...payload,
        before: input.before === undefined ? null : JSON.stringify(input.before),
        after: input.after === undefined ? null : JSON.stringify(input.after),
        prev_hash: prevHash,
        row_hash: rowHash,
      })
      .returning('id')
      .executeTakeFirstOrThrow();

    return inserted.id;
  }

  /** Recomputes a tenant's chain. Used by tests and by future audit tooling. */
  async verifyChain(
    trx: Transaction<DB>,
    tenantId: string,
  ): Promise<{ ok: boolean; brokenAt?: string }> {
    const rows = await trx
      .selectFrom('audit_event')
      .selectAll()
      .where('tenant_id', '=', tenantId)
      .orderBy('id', 'asc')
      .execute();

    let prev: string | null = null;
    for (const row of rows) {
      if (row.prev_hash !== prev) return { ok: false, brokenAt: row.id };
      const payload = {
        tenant_id: row.tenant_id,
        actor_type: row.actor_type,
        actor_id: row.actor_id ?? null,
        entity_type: row.entity_type,
        entity_id: row.entity_id ?? null,
        action: row.action,
        before: row.before ?? null,
        after: row.after ?? null,
        reason: row.reason ?? null,
        location_id: row.location_id ?? null,
        support_session_id: row.support_session_id ?? null,
        correlation_id: row.correlation_id ?? null,
      };
      const expected: string = createHash('sha256')
        .update(`${prev ?? ''}|${canonical(payload)}`)
        .digest('hex');
      if (expected !== row.row_hash) return { ok: false, brokenAt: row.id };
      prev = row.row_hash;
    }
    return { ok: true };
  }
}
