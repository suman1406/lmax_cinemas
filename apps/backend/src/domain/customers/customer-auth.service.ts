import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { sql } from 'kysely';
import { AuditService } from '../../core/audit/audit.service';
import { SessionService, TokenPair } from '../../core/auth/session.service';
import { CryptoService } from '../../core/crypto/crypto.service';
import { UnitOfWork } from '../../core/database/unit-of-work';
import { AppError } from '../../core/errors/app-error';
import { MESSAGING_PORT, MessagingPort } from '../../core/messaging/messaging.port';
import { IdentifierKind, normalizeIdentifier } from './identifier.util';

export class OtpRateLimitedError extends AppError {
  constructor(message = 'Too many verification requests. Try again later.') {
    super('OTP_RATE_LIMITED', message, 429);
  }
}

export class OtpInvalidError extends AppError {
  constructor(message = 'Invalid or expired code') {
    super('OTP_INVALID', message, 400);
  }
}

export class AccountSuspendedError extends AppError {
  constructor() {
    super('ACCOUNT_SUSPENDED', 'This account is not active', 403);
  }
}

@Injectable()
export class CustomerAuthService {
  private readonly otpTtl: number;
  private readonly maxAttempts: number;
  private readonly maxPerHour: number;
  private readonly minResendSeconds: number;

  constructor(
    private readonly uow: UnitOfWork,
    private readonly crypto: CryptoService,
    private readonly sessions: SessionService,
    private readonly audit: AuditService,
    @Inject(MESSAGING_PORT) private readonly messaging: MessagingPort,
    config: ConfigService,
  ) {
    this.otpTtl = config.getOrThrow<number>('OTP_TTL_SECONDS');
    this.maxAttempts = config.getOrThrow<number>('OTP_MAX_ATTEMPTS');
    this.maxPerHour = config.getOrThrow<number>('OTP_MAX_PER_HOUR');
    this.minResendSeconds = config.getOrThrow<number>('OTP_MIN_RESEND_SECONDS');
  }

  /**
   * ACC-001 + ACC-002. Issues a one-time code to the given phone or email.
   *
   * The response is identical whether or not an account exists. Anything else
   * would turn this endpoint into an account-enumeration oracle, letting an
   * attacker discover which phone numbers are registered customers.
   */
  async requestOtp(
    tenantId: string,
    kind: IdentifierKind,
    rawIdentifier: string,
  ): Promise<{ expires_in: number }> {
    const identifier = normalizeIdentifier(kind, rawIdentifier);

    await this.uow.withTenant({ tenantId }, async (trx) => {
      // Both windows are evaluated by PostgreSQL against its own now(), never
      // by comparing a database timestamp to the Node clock. The two clocks can
      // differ by milliseconds, and a database running slightly ahead would
      // otherwise make every second request look like it arrived "before" the
      // first one and trip the cooldown.
      const recent = await trx
        .selectFrom('otp_challenge')
        .select(({ fn }) => [
          fn.countAll<string>().as('count'),
          sql<boolean>`coalesce(max(created_at) > now() - make_interval(secs => ${this.minResendSeconds}), false)`.as(
            'in_cooldown',
          ),
        ])
        .where('kind', '=', kind)
        .where('identifier_value', '=', identifier)
        .where(sql<boolean>`created_at >= now() - interval '1 hour'`)
        .executeTakeFirstOrThrow();

      if (Number(recent.count) >= this.maxPerHour) throw new OtpRateLimitedError();
      if (recent.in_cooldown) {
        throw new OtpRateLimitedError('A code was just sent. Please wait before retrying.');
      }

      const code = this.crypto.generateOtpCode();
      await trx
        .insertInto('otp_challenge')
        .values({
          tenant_id: tenantId,
          identifier_value: identifier,
          kind,
          purpose: 'LOGIN',
          code_hash: this.crypto.hashOtpCode(code),
          expires_at: new Date(Date.now() + this.otpTtl * 1000),
        })
        .execute();

      // Sent inside the transaction so a failed insert cannot deliver a code
      // that was never persisted. A messaging failure rolls the challenge back.
      await this.messaging.send({
        channel: kind === 'PHONE' ? 'SMS' : 'EMAIL',
        to: identifier,
        template: 'otp.login',
        data: { code, ttl_minutes: String(Math.round(this.otpTtl / 60)) },
      });
    });

    return { expires_in: this.otpTtl };
  }

  /**
   * Verifies the code. On first success for an unknown identifier the customer
   * account is created here — signup and login are the same flow (spec §1.4),
   * so there is no separate registration step to get out of sync.
   */
  async verifyOtp(
    tenantId: string,
    kind: IdentifierKind,
    rawIdentifier: string,
    code: string,
    deviceInfo?: Record<string, unknown>,
  ): Promise<TokenPair & { is_new_account: boolean }> {
    const identifier = normalizeIdentifier(kind, rawIdentifier);

    /**
     * The transaction RETURNS a failure instead of throwing one.
     *
     * Throwing inside the transaction would roll back the attempt counter and
     * the challenge burn along with it, so every wrong guess would be free and
     * the brute-force cap would never engage. Verification failures must be
     * durable, so the transaction commits and the error is raised afterwards.
     */
    const outcome = await this.uow.withTenant({ tenantId }, async (trx) => {
      const challenge = await trx
        .selectFrom('otp_challenge')
        .selectAll()
        .where('kind', '=', kind)
        .where('identifier_value', '=', identifier)
        .where('purpose', '=', 'LOGIN')
        .where('consumed_at', 'is', null)
        .orderBy('created_at', 'desc')
        .limit(1)
        // Serialises concurrent verifies of the same challenge, so the attempt
        // counter cannot be bypassed by firing requests in parallel.
        .forUpdate()
        .executeTakeFirst();

      if (!challenge) return { kind: 'invalid' as const };

      // Expiry is evaluated by the database, consistent with the rate-limit
      // windows above.
      const live = await sql<{ expired: boolean }>`
        SELECT ${challenge.expires_at}::timestamptz <= now() AS expired
      `.execute(trx);
      if (live.rows[0].expired || challenge.attempts >= this.maxAttempts) {
        return { kind: 'invalid' as const };
      }

      // Count the attempt before checking it, so a crash mid-verify can only
      // ever over-count. Under-counting would hand an attacker free guesses.
      const updated = await trx
        .updateTable('otp_challenge')
        .set({ attempts: sql`attempts + 1` })
        .where('id', '=', challenge.id)
        .returning('attempts')
        .executeTakeFirstOrThrow();

      const matches = this.crypto.safeEquals(
        challenge.code_hash,
        this.crypto.hashOtpCode(code),
      );
      if (!matches) {
        if (updated.attempts >= this.maxAttempts) {
          // Burn the challenge once the budget is spent; a fresh code is needed.
          await trx
            .updateTable('otp_challenge')
            .set({ consumed_at: new Date() })
            .where('id', '=', challenge.id)
            .execute();
        }
        return { kind: 'invalid' as const };
      }

      await trx
        .updateTable('otp_challenge')
        .set({ consumed_at: new Date() })
        .where('id', '=', challenge.id)
        .execute();

      const existing = await trx
        .selectFrom('customer_identifier')
        .innerJoin('customer', 'customer.id', 'customer_identifier.customer_id')
        .select([
          'customer.id as id',
          'customer.status as status',
          'customer_identifier.id as identifier_id',
        ])
        .where('customer_identifier.kind', '=', kind)
        .where('customer_identifier.value', '=', identifier)
        .executeTakeFirst();

      let customerId: string;
      let isNew = false;

      if (existing) {
        // Returned, not thrown: the code was correct and must stay consumed
        // even though the account cannot be used.
        if (existing.status !== 'ACTIVE') return { kind: 'suspended' as const };
        customerId = existing.id;
        // A successful code proves control of the channel, so record it.
        await trx
          .updateTable('customer_identifier')
          .set({ verified_at: new Date() })
          .where('id', '=', existing.identifier_id)
          .where('verified_at', 'is', null)
          .execute();
      } else {
        const customer = await trx
          .insertInto('customer')
          .values({ tenant_id: tenantId })
          .returning('id')
          .executeTakeFirstOrThrow();
        customerId = customer.id;
        isNew = true;
        await trx
          .insertInto('customer_identifier')
          .values({
            tenant_id: tenantId,
            customer_id: customerId,
            kind,
            value: identifier,
            verified_at: new Date(),
            is_primary: true,
          })
          .execute();
        await this.audit.record(trx, {
          tenantId,
          actorType: 'CUSTOMER',
          actorId: customerId,
          entityType: 'customer',
          entityId: customerId,
          action: 'customer.provisioned',
          after: { kind },
        });
      }

      const pair = await this.sessions.issue(trx, {
        tenantId,
        principalType: 'CUSTOMER',
        principalId: customerId,
        audience: 'customer',
        deviceInfo,
      });
      return { kind: 'ok' as const, pair, isNew };
    });

    if (outcome.kind === 'invalid') throw new OtpInvalidError();
    if (outcome.kind === 'suspended') throw new AccountSuspendedError();
    return { ...outcome.pair, is_new_account: outcome.isNew };
  }
}
