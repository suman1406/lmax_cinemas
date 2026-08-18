import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Transaction, sql } from 'kysely';
import { CryptoService } from '../crypto/crypto.service';
import { DB } from '../database/schema';
import { UnitOfWork } from '../database/unit-of-work';
import { UnauthorizedError } from './auth.guard';
import { Audience, Principal, PrincipalType } from './principal';
import { TokenService } from './token.service';

export interface IssueSessionInput {
  tenantId: string;
  principalType: PrincipalType;
  principalId: string;
  audience: Audience;
  locationIds?: string[];
  staffKind?: 'LMAX' | 'SO';
  deviceInfo?: Record<string, unknown>;
}

export interface TokenPair {
  access_token: string;
  refresh_token: string;
  token_type: 'Bearer';
  expires_in: number;
}

@Injectable()
export class SessionService {
  private readonly refreshTtlSeconds: number;

  constructor(
    private readonly uow: UnitOfWork,
    private readonly tokens: TokenService,
    private readonly crypto: CryptoService,
    config: ConfigService,
  ) {
    this.refreshTtlSeconds = config.getOrThrow<number>('REFRESH_TOKEN_TTL_SECONDS');
  }

  /**
   * Creates a session row and returns a token pair. The refresh token is a
   * random opaque string; only its hash is stored, so the database never holds
   * anything that can be replayed.
   */
  async issue(trx: Transaction<DB>, input: IssueSessionInput): Promise<TokenPair> {
    const refreshToken = this.crypto.generateOpaqueToken();
    const expiresAt = new Date(Date.now() + this.refreshTtlSeconds * 1000);

    const session = await trx
      .insertInto('session')
      .values({
        tenant_id: input.tenantId,
        principal_type: input.principalType,
        principal_id: input.principalId,
        audience: input.audience,
        refresh_hash: this.crypto.hashToken(refreshToken),
        device_info: JSON.stringify(input.deviceInfo ?? {}),
        expires_at: expiresAt,
      })
      .returning('id')
      .executeTakeFirstOrThrow();

    const principal: Principal = {
      type: input.principalType,
      id: input.principalId,
      tenantId: input.tenantId,
      audience: input.audience,
      sessionId: session.id,
      locationIds: input.locationIds,
      staffKind: input.staffKind,
    };

    return {
      access_token: this.tokens.signAccessToken(principal),
      refresh_token: refreshToken,
      token_type: 'Bearer',
      expires_in: this.tokens.accessTtlSeconds,
    };
  }

  /**
   * Rotates a refresh token: the presented token is consumed and a new session
   * is issued in its place.
   *
   * Rotation is what makes a stolen refresh token detectable. If a token that
   * has already been rotated is presented again, either the legitimate client
   * or an attacker is replaying it, and there is no way to tell which — so
   * every session for that principal is revoked and both parties must
   * re-authenticate. Failing safe is the only correct behaviour when a
   * credential may have leaked.
   */
  async refresh(
    tenantId: string,
    audience: Audience,
    refreshToken: string,
    deviceInfo?: Record<string, unknown>,
  ): Promise<TokenPair> {
    const hash = this.crypto.hashToken(refreshToken);

    // Reuse detection must SURVIVE the failure it reports: revoking inside a
    // transaction that then throws would roll the revocation back, leaving the
    // leaked token family fully usable. The transaction therefore returns the
    // breach, and the revocation runs in its own committed transaction.
    const outcome = await this.uow.withTenant({ tenantId }, async (trx) => {
      const session = await trx
        .selectFrom('session')
        .selectAll()
        .where('refresh_hash', '=', hash)
        .where('audience', '=', audience)
        .executeTakeFirst();

      if (!session) return { kind: 'invalid' as const };
      if (session.rotated_to) {
        return { kind: 'reused' as const, principalId: session.principal_id };
      }

      const expired = await sql<{ expired: boolean }>`
        SELECT ${session.expires_at}::timestamptz <= now() AS expired
      `.execute(trx);
      if (session.revoked_at !== null || expired.rows[0].expired) {
        return { kind: 'invalid' as const };
      }

      const scope = await this.loadPrincipalScope(trx, session.principal_type, session.principal_id);
      if (!scope) return { kind: 'invalid' as const };

      const pair = await this.issue(trx, {
        tenantId,
        principalType: session.principal_type,
        principalId: session.principal_id,
        audience,
        locationIds: scope.locationIds,
        staffKind: scope.staffKind,
        deviceInfo,
      });

      const successor = await trx
        .selectFrom('session')
        .select('id')
        .where('refresh_hash', '=', this.crypto.hashToken(pair.refresh_token))
        .executeTakeFirstOrThrow();

      await trx
        .updateTable('session')
        .set({
          rotated_to: successor.id,
          revoked_at: new Date(),
          revoked_reason: 'rotated',
          last_used_at: new Date(),
        })
        .where('id', '=', session.id)
        .execute();

      return { kind: 'ok' as const, pair };
    });

    if (outcome.kind === 'reused') {
      await this.revokeAll(tenantId, outcome.principalId, 'refresh_token_reuse_detected');
      throw new UnauthorizedError(
        'REFRESH_REUSED',
        'Refresh token was already used; all sessions revoked',
      );
    }
    if (outcome.kind === 'invalid') {
      throw new UnauthorizedError('REFRESH_INVALID', 'Invalid refresh token');
    }
    return outcome.pair;
  }

  /**
   * Re-reads scope at refresh time rather than copying it from the old token,
   * so a suspended account or a changed location assignment takes effect on the
   * next refresh instead of persisting for the life of the session.
   */
  private async loadPrincipalScope(
    trx: Transaction<DB>,
    principalType: PrincipalType,
    principalId: string,
  ): Promise<{ locationIds?: string[]; staffKind?: 'LMAX' | 'SO' } | null> {
    if (principalType === 'CUSTOMER') {
      const customer = await trx
        .selectFrom('customer')
        .select(['id', 'status'])
        .where('id', '=', principalId)
        .executeTakeFirst();
      return customer && customer.status === 'ACTIVE' ? {} : null;
    }
    if (principalType === 'STAFF') {
      const staff = await trx
        .selectFrom('staff_user')
        .select(['id', 'status', 'kind'])
        .where('id', '=', principalId)
        .executeTakeFirst();
      if (!staff || staff.status !== 'ACTIVE') return null;
      const roles = await trx
        .selectFrom('staff_role')
        .select('location_ids')
        .where('staff_user_id', '=', principalId)
        .execute();
      const locationIds = [...new Set(roles.flatMap((r) => r.location_ids))];
      return { locationIds: locationIds.length ? locationIds : undefined, staffKind: staff.kind };
    }
    return {};
  }

  async listActiveSessions(tenantId: string, principalId: string) {
    return this.uow.withTenant({ tenantId }, (trx) =>
      trx
        .selectFrom('session')
        .select(['id', 'device_info', 'created_at', 'last_used_at', 'expires_at'])
        .where('principal_id', '=', principalId)
        .where('revoked_at', 'is', null)
        .orderBy('created_at', 'desc')
        .execute(),
    );
  }

  /** ACC-006: a user can revoke a specific session. Returns false if not theirs. */
  async revokeSession(
    tenantId: string,
    principalId: string,
    sessionId: string,
    reason = 'user_revoked',
  ): Promise<boolean> {
    return this.uow.withTenant({ tenantId }, async (trx) => {
      const result = await trx
        .updateTable('session')
        .set({ revoked_at: new Date(), revoked_reason: reason })
        .where('id', '=', sessionId)
        // Ownership is part of the predicate: another user's session id simply
        // matches nothing, so it is indistinguishable from a missing one.
        .where('principal_id', '=', principalId)
        .where('revoked_at', 'is', null)
        .executeTakeFirst();
      return Number(result.numUpdatedRows) > 0;
    });
  }

  async revokeAllForPrincipal(
    trx: Transaction<DB>,
    principalId: string,
    reason: string,
  ): Promise<void> {
    await trx
      .updateTable('session')
      .set({ revoked_at: new Date(), revoked_reason: reason })
      .where('principal_id', '=', principalId)
      .where('revoked_at', 'is', null)
      .execute();
  }

  async revokeAll(tenantId: string, principalId: string, reason: string): Promise<void> {
    await this.uow.withTenant({ tenantId }, (trx) =>
      this.revokeAllForPrincipal(trx, principalId, reason),
    );
  }
}
