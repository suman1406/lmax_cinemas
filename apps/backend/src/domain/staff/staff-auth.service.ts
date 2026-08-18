import { Injectable } from '@nestjs/common';
import { Transaction, sql } from 'kysely';
import { AuditService } from '../../core/audit/audit.service';
import { UnauthorizedError } from '../../core/auth/auth.guard';
import { Audience } from '../../core/auth/principal';
import { SessionService, TokenPair } from '../../core/auth/session.service';
import { TokenService } from '../../core/auth/token.service';
import { CryptoService } from '../../core/crypto/crypto.service';
import { DB } from '../../core/database/schema';
import { UnitOfWork } from '../../core/database/unit-of-work';
import { AppError } from '../../core/errors/app-error';
import { TotpService } from './totp.service';

export class InvalidCredentialsError extends UnauthorizedError {
  constructor() {
    super('INVALID_CREDENTIALS', 'Invalid email or password');
  }
}

export class InviteInvalidError extends AppError {
  constructor(message = 'Invite is invalid or has expired') {
    super('INVITE_INVALID', message, 400);
  }
}

export class MfaRequiredError extends AppError {
  constructor() {
    super('MFA_REQUIRED', 'Multi-factor authentication is required', 401);
  }
}

export type LoginResult =
  | ({ mfa_required: false } & TokenPair)
  | { mfa_required: true; mfa_step: 'ENROLL' | 'VERIFY'; challenge_token: string };

/**
 * Argon2 hash of a random value, used to spend comparable time when the account
 * does not exist. Without it, "no such user" returns measurably faster than
 * "wrong password", which turns login into an account-enumeration oracle.
 */
const DUMMY_HASH =
  '$argon2id$v=19$m=19456,t=2,p=1$c29tZXNhbHR2YWx1ZQ$JXQqQ0hkYnBLcm1BbGxUaGVUaW1lSGVyZQ';

@Injectable()
export class StaffAuthService {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly crypto: CryptoService,
    private readonly sessions: SessionService,
    private readonly tokens: TokenService,
    private readonly totp: TotpService,
    private readonly audit: AuditService,
  ) {}

  /**
   * ACC-004: accepting an invitation is the ONLY way a staff account gains a
   * credential. There is no signup route anywhere in the staff surface.
   */
  async acceptInvite(
    tenantId: string,
    token: string,
    password: string,
  ): Promise<{ email: string; status: string }> {
    const tokenHash = this.crypto.hashToken(token);

    return this.uow.withTenant({ tenantId }, async (trx) => {
      const invite = await trx
        .selectFrom('staff_invite')
        .selectAll()
        .where('token_hash', '=', tokenHash)
        .forUpdate()
        .executeTakeFirst();

      if (
        !invite ||
        invite.accepted_at !== null ||
        new Date(invite.expires_at as unknown as string).getTime() <= Date.now()
      ) {
        throw new InviteInvalidError();
      }

      const staff = await trx
        .selectFrom('staff_user')
        .selectAll()
        .where('id', '=', invite.staff_user_id)
        .executeTakeFirst();
      if (!staff || staff.status === 'REVOKED') throw new InviteInvalidError();

      const passwordHash = await this.crypto.hashPassword(password);
      await trx
        .insertInto('staff_credential')
        .values({
          staff_user_id: staff.id,
          tenant_id: tenantId,
          password_hash: passwordHash,
        })
        .onConflict((oc) =>
          oc.column('staff_user_id').doUpdateSet({
            password_hash: passwordHash,
            password_changed_at: new Date(),
          }),
        )
        .execute();

      await trx
        .updateTable('staff_user')
        .set({ status: 'ACTIVE' })
        .where('id', '=', staff.id)
        .execute();

      await trx
        .updateTable('staff_invite')
        .set({ accepted_at: new Date() })
        .where('id', '=', invite.id)
        .execute();

      await this.audit.record(trx, {
        tenantId,
        actorType: 'STAFF',
        actorId: staff.id,
        entityType: 'staff_user',
        entityId: staff.id,
        action: 'staff.invite.accepted',
        before: { status: staff.status },
        after: { status: 'ACTIVE' },
      });

      return { email: staff.email, status: 'ACTIVE' };
    });
  }

  async login(
    tenantId: string,
    audience: Audience,
    email: string,
    password: string,
    deviceInfo?: Record<string, unknown>,
  ): Promise<LoginResult> {
    return this.uow.withTenant({ tenantId }, async (trx) => {
      const staff = await trx
        .selectFrom('staff_user')
        .leftJoin('staff_credential', 'staff_credential.staff_user_id', 'staff_user.id')
        .select([
          'staff_user.id as id',
          'staff_user.status as status',
          'staff_user.kind as kind',
          'staff_user.email as email',
          'staff_user.name as name',
          'staff_credential.password_hash as password_hash',
          'staff_credential.totp_secret_ref as totp_secret_ref',
          'staff_credential.mfa_enrolled_at as mfa_enrolled_at',
        ])
        .where(sql<boolean>`lower(staff_user.email) = ${email.trim().toLowerCase()}`)
        .executeTakeFirst();

      const ok = await this.crypto.verifyPassword(
        staff?.password_hash ?? DUMMY_HASH,
        password,
      );
      // One error for every failure mode: unknown account, wrong password,
      // suspended, or invited-but-never-accepted. Distinguishing them would
      // disclose which addresses are real staff accounts.
      if (!staff || !ok || staff.status !== 'ACTIVE') throw new InvalidCredentialsError();

      // The staff audience is for LMAX tenant staff; Second Origin operators
      // authenticate on their own audience even though both are staff_user rows.
      const expectedKind = audience === 'so' ? 'SO' : 'LMAX';
      if (staff.kind !== expectedKind) throw new InvalidCredentialsError();

      const scope = await this.loadScope(trx, staff.id);

      if (scope.requiresMfa) {
        const step = staff.mfa_enrolled_at ? 'VERIFY' : 'ENROLL';
        return {
          mfa_required: true as const,
          mfa_step: step,
          challenge_token: this.tokens.signMfaChallenge(staff.id, tenantId, audience, step),
        };
      }

      const pair = await this.sessions.issue(trx, {
        tenantId,
        principalType: 'STAFF',
        principalId: staff.id,
        audience,
        locationIds: scope.locationIds,
        staffKind: staff.kind,
        deviceInfo,
      });
      return { mfa_required: false as const, ...pair };
    });
  }

  /** Issues a TOTP secret. Enrolment only completes when a code is verified. */
  async enrollMfa(
    tenantId: string,
    staffUserId: string,
  ): Promise<{ secret: string; otpauth_uri: string }> {
    return this.uow.withTenant({ tenantId }, async (trx) => {
      const staff = await trx
        .selectFrom('staff_user')
        .innerJoin('staff_credential', 'staff_credential.staff_user_id', 'staff_user.id')
        .select([
          'staff_user.id as id',
          'staff_user.email as email',
          'staff_credential.mfa_enrolled_at as mfa_enrolled_at',
        ])
        .where('staff_user.id', '=', staffUserId)
        .executeTakeFirst();
      if (!staff) throw new InvalidCredentialsError();
      if (staff.mfa_enrolled_at) {
        // Re-enrolment would let anyone holding a password swap the second
        // factor, defeating it. Resetting MFA is an administrative action.
        throw new AppError('MFA_ALREADY_ENROLLED', 'MFA is already enrolled', 409);
      }

      const secret = this.totp.generateSecret();
      await trx
        .updateTable('staff_credential')
        .set({ totp_secret_ref: this.totp.toSecretRef(secret) })
        .where('staff_user_id', '=', staffUserId)
        .execute();

      return {
        secret,
        otpauth_uri: this.totp.buildUri(secret, staff.email, 'LMAX Cinemas'),
      };
    });
  }

  async verifyMfa(
    tenantId: string,
    audience: Audience,
    staffUserId: string,
    code: string,
    deviceInfo?: Record<string, unknown>,
  ): Promise<TokenPair> {
    return this.uow.withTenant({ tenantId }, async (trx) => {
      const staff = await trx
        .selectFrom('staff_user')
        .innerJoin('staff_credential', 'staff_credential.staff_user_id', 'staff_user.id')
        .select([
          'staff_user.id as id',
          'staff_user.status as status',
          'staff_user.kind as kind',
          'staff_credential.totp_secret_ref as totp_secret_ref',
          'staff_credential.mfa_enrolled_at as mfa_enrolled_at',
        ])
        .where('staff_user.id', '=', staffUserId)
        .executeTakeFirst();

      if (!staff || staff.status !== 'ACTIVE' || !staff.totp_secret_ref) {
        throw new InvalidCredentialsError();
      }
      const secret = this.totp.resolveSecret(staff.totp_secret_ref);
      if (!secret || !this.totp.verify(secret, code)) throw new InvalidCredentialsError();

      if (!staff.mfa_enrolled_at) {
        await trx
          .updateTable('staff_credential')
          .set({ mfa_enrolled_at: new Date() })
          .where('staff_user_id', '=', staffUserId)
          .execute();
        await this.audit.record(trx, {
          tenantId,
          actorType: 'STAFF',
          actorId: staffUserId,
          entityType: 'staff_credential',
          entityId: staffUserId,
          action: 'staff.mfa.enrolled',
        });
      }

      const scope = await this.loadScope(trx, staffUserId);
      return this.sessions.issue(trx, {
        tenantId,
        principalType: 'STAFF',
        principalId: staffUserId,
        audience,
        locationIds: scope.locationIds,
        staffKind: staff.kind,
        deviceInfo,
      });
    });
  }

  async profile(tenantId: string, staffUserId: string) {
    return this.uow.withTenant({ tenantId }, async (trx) => {
      const staff = await trx
        .selectFrom('staff_user')
        .select(['id', 'email', 'name', 'kind', 'status'])
        .where('id', '=', staffUserId)
        .executeTakeFirst();
      if (!staff) throw new InvalidCredentialsError();

      // ACC-003: roles, tenant and assigned locations on the profile.
      const roles = await trx
        .selectFrom('staff_role')
        .innerJoin('role', 'role.id', 'staff_role.role_id')
        .select(['role.key as key', 'role.name as name', 'staff_role.location_ids as location_ids'])
        .where('staff_role.staff_user_id', '=', staffUserId)
        .execute();

      const capabilities = await trx
        .selectFrom('staff_role')
        .innerJoin('role_capability', 'role_capability.role_id', 'staff_role.role_id')
        .select('role_capability.capability_key as key')
        .where('staff_role.staff_user_id', '=', staffUserId)
        .distinct()
        .execute();

      return {
        ...staff,
        tenant_id: tenantId,
        roles: roles.map((r) => ({ key: r.key, name: r.name, location_ids: r.location_ids })),
        location_ids: [...new Set(roles.flatMap((r) => r.location_ids))],
        capabilities: capabilities.map((c) => c.key).sort(),
      };
    });
  }

  private async loadScope(
    trx: Transaction<DB>,
    staffUserId: string,
  ): Promise<{ requiresMfa: boolean; locationIds?: string[] }> {
    const roles = await trx
      .selectFrom('staff_role')
      .innerJoin('role', 'role.id', 'staff_role.role_id')
      .select(['role.requires_mfa as requires_mfa', 'staff_role.location_ids as location_ids'])
      .where('staff_role.staff_user_id', '=', staffUserId)
      .execute();

    const locationIds = [...new Set(roles.flatMap((r) => r.location_ids))];
    return {
      // Any MFA-requiring role forces MFA: holding a privileged role must not
      // be weakened by also holding an unprivileged one.
      requiresMfa: roles.some((r) => r.requires_mfa),
      locationIds: locationIds.length ? locationIds : undefined,
    };
  }
}
