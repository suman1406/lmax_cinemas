import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { sql } from 'kysely';
import { AuditService } from '../../core/audit/audit.service';
import { Principal } from '../../core/auth/principal';
import { SessionService } from '../../core/auth/session.service';
import { CryptoService } from '../../core/crypto/crypto.service';
import { UnitOfWork } from '../../core/database/unit-of-work';
import { AppError, NotFoundError } from '../../core/errors/app-error';
import { MESSAGING_PORT, MessagingPort } from '../../core/messaging/messaging.port';
import { Inject } from '@nestjs/common';

export class StaffConflictError extends AppError {
  constructor(code: string, message: string) {
    super(code, message, 409);
  }
}

export interface InviteStaffInput {
  email: string;
  name: string;
  role_key: string;
  location_ids?: string[];
}

/**
 * Staff lifecycle administration (ACC-004: invite, activate, suspend, revoke).
 * Every mutation writes an audit event in the same transaction (PRD §14).
 */
@Injectable()
export class StaffAdminService {
  private readonly inviteTtlHours: number;

  constructor(
    private readonly uow: UnitOfWork,
    private readonly crypto: CryptoService,
    private readonly audit: AuditService,
    private readonly sessions: SessionService,
    @Inject(MESSAGING_PORT) private readonly messaging: MessagingPort,
    config: ConfigService,
  ) {
    this.inviteTtlHours = config.getOrThrow<number>('STAFF_INVITE_TTL_HOURS');
  }

  async list(tenantId: string) {
    return this.uow.withTenant({ tenantId }, (trx) =>
      trx
        .selectFrom('staff_user')
        .leftJoin('staff_role', 'staff_role.staff_user_id', 'staff_user.id')
        .leftJoin('role', 'role.id', 'staff_role.role_id')
        .select([
          'staff_user.id as id',
          'staff_user.email as email',
          'staff_user.name as name',
          'staff_user.status as status',
          'staff_user.kind as kind',
          'role.key as role_key',
          'staff_role.location_ids as location_ids',
        ])
        .where('staff_user.kind', '=', 'LMAX')
        .orderBy('staff_user.created_at', 'desc')
        .execute(),
    );
  }

  async invite(actor: Principal, input: InviteStaffInput) {
    const email = input.email.trim().toLowerCase();

    return this.uow.withTenant({ tenantId: actor.tenantId }, async (trx) => {
      const role = await trx
        .selectFrom('role')
        .select(['id', 'key'])
        .where('key', '=', input.role_key)
        .executeTakeFirst();
      if (!role) throw new NotFoundError('ROLE_NOT_FOUND', 'Unknown role');

      const locationIds = input.location_ids ?? [];
      if (locationIds.length) {
        const found = await trx
          .selectFrom('location')
          .select('id')
          .where('id', 'in', locationIds)
          .execute();
        // RLS already limits this to the caller's tenant, so a location from
        // another tenant simply is not found here.
        if (found.length !== locationIds.length) {
          throw new NotFoundError('LOCATION_NOT_FOUND', 'Unknown location');
        }
      }

      const existing = await trx
        .selectFrom('staff_user')
        .select(['id', 'status'])
        .where(sql<boolean>`lower(email) = ${email}`)
        .executeTakeFirst();

      if (existing && existing.status !== 'INVITED') {
        throw new StaffConflictError('STAFF_EXISTS', 'A staff account already exists for this email');
      }

      const staffUserId =
        existing?.id ??
        (
          await trx
            .insertInto('staff_user')
            .values({
              tenant_id: actor.tenantId,
              kind: 'LMAX',
              email,
              name: input.name,
              status: 'INVITED',
            })
            .returning('id')
            .executeTakeFirstOrThrow()
        ).id;

      // Re-inviting replaces the role assignment rather than accumulating roles.
      await trx.deleteFrom('staff_role').where('staff_user_id', '=', staffUserId).execute();
      await trx
        .insertInto('staff_role')
        .values({
          staff_user_id: staffUserId,
          role_id: role.id,
          tenant_id: actor.tenantId,
          location_ids: locationIds,
        })
        .execute();

      const token = this.crypto.generateOpaqueToken();
      const expiresAt = new Date(Date.now() + this.inviteTtlHours * 3600 * 1000);
      await trx
        .insertInto('staff_invite')
        .values({
          tenant_id: actor.tenantId,
          staff_user_id: staffUserId,
          email,
          token_hash: this.crypto.hashToken(token),
          expires_at: expiresAt,
          invited_by: actor.id,
        })
        .execute();

      await this.audit.record(trx, {
        tenantId: actor.tenantId,
        actorType: 'STAFF',
        actorId: actor.id,
        entityType: 'staff_user',
        entityId: staffUserId,
        action: 'staff.invited',
        after: { email, role: role.key, location_ids: locationIds },
      });

      // The token leaves the system only through the invite message; it is
      // never returned in the API response, so an operator who can read
      // responses cannot mint a working invite link for someone else's address.
      await this.messaging.send({
        channel: 'EMAIL',
        to: email,
        template: 'staff.invite',
        data: { token, expires_at: expiresAt.toISOString() },
      });

      return { id: staffUserId, email, status: 'INVITED', expires_at: expiresAt };
    });
  }

  async changeStatus(
    actor: Principal,
    staffUserId: string,
    next: 'ACTIVE' | 'SUSPENDED' | 'REVOKED',
    reason?: string,
  ) {
    return this.uow.withTenant({ tenantId: actor.tenantId }, async (trx) => {
      const staff = await trx
        .selectFrom('staff_user')
        .select(['id', 'status', 'email'])
        .where('id', '=', staffUserId)
        .executeTakeFirst();
      if (!staff) throw new NotFoundError();

      if (staff.status === 'REVOKED') {
        // Revocation is terminal; restoring access requires a fresh invitation
        // so that reinstatement is always an explicit, audited decision.
        throw new StaffConflictError('STAFF_REVOKED', 'A revoked account cannot be changed');
      }
      if (next === 'ACTIVE' && staff.status === 'INVITED') {
        throw new StaffConflictError(
          'INVITE_PENDING',
          'The invitation has not been accepted yet',
        );
      }

      await trx
        .updateTable('staff_user')
        .set({ status: next })
        .where('id', '=', staffUserId)
        .execute();

      // Losing access must be immediate, not at token expiry (PRD §12).
      if (next !== 'ACTIVE') {
        await this.sessions.revokeAllForPrincipal(
          trx,
          staffUserId,
          next === 'REVOKED' ? 'staff_revoked' : 'staff_suspended',
        );
      }

      await this.audit.record(trx, {
        tenantId: actor.tenantId,
        actorType: 'STAFF',
        actorId: actor.id,
        entityType: 'staff_user',
        entityId: staffUserId,
        action: `staff.${next.toLowerCase()}`,
        before: { status: staff.status },
        after: { status: next },
        reason: reason ?? null,
      });

      return { id: staffUserId, status: next };
    });
  }

  async setRole(
    actor: Principal,
    staffUserId: string,
    roleKey: string,
    locationIds: string[],
  ) {
    return this.uow.withTenant({ tenantId: actor.tenantId }, async (trx) => {
      const staff = await trx
        .selectFrom('staff_user')
        .select(['id'])
        .where('id', '=', staffUserId)
        .executeTakeFirst();
      if (!staff) throw new NotFoundError();

      const role = await trx
        .selectFrom('role')
        .select(['id', 'key'])
        .where('key', '=', roleKey)
        .executeTakeFirst();
      if (!role) throw new NotFoundError('ROLE_NOT_FOUND', 'Unknown role');

      if (locationIds.length) {
        const found = await trx
          .selectFrom('location')
          .select('id')
          .where('id', 'in', locationIds)
          .execute();
        if (found.length !== locationIds.length) {
          throw new NotFoundError('LOCATION_NOT_FOUND', 'Unknown location');
        }
      }

      const before = await trx
        .selectFrom('staff_role')
        .innerJoin('role', 'role.id', 'staff_role.role_id')
        .select(['role.key as role_key', 'staff_role.location_ids as location_ids'])
        .where('staff_role.staff_user_id', '=', staffUserId)
        .execute();

      await trx.deleteFrom('staff_role').where('staff_user_id', '=', staffUserId).execute();
      await trx
        .insertInto('staff_role')
        .values({
          staff_user_id: staffUserId,
          role_id: role.id,
          tenant_id: actor.tenantId,
          location_ids: locationIds,
        })
        .execute();

      await this.audit.record(trx, {
        tenantId: actor.tenantId,
        actorType: 'STAFF',
        actorId: actor.id,
        entityType: 'staff_user',
        entityId: staffUserId,
        action: 'staff.roles.changed',
        before: { roles: before },
        after: { roles: [{ role_key: role.key, location_ids: locationIds }] },
      });

      return { id: staffUserId, role_key: role.key, location_ids: locationIds };
    });
  }
}
