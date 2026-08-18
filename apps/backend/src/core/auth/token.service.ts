import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import jwt from 'jsonwebtoken';
import { AccessTokenClaims, Audience, Principal, TokenType } from './principal';

const ISSUER = 'lmax';

/**
 * Issues and verifies access tokens.
 *
 * Access tokens are stateless JWTs with a short lifetime; refresh tokens are
 * opaque random strings stored (hashed) as `session` rows. That split is
 * deliberate: stateless access tokens keep the hot path free of database
 * lookups, while the stateful refresh token is what makes revocation real
 * (ACC-006). The short access TTL bounds how long a revoked session keeps
 * working.
 *
 * HS256 is sufficient while one service both signs and verifies. Moving to an
 * asymmetric algorithm becomes necessary only if a second service must verify
 * tokens without holding the signing key. (Unrelated to QR ticket tokens,
 * which are Ed25519-signed by design — PRD §7.2.)
 */
@Injectable()
export class TokenService {
  private readonly secret: string;
  private readonly accessTtl: number;
  private readonly mfaTtl: number;

  constructor(config: ConfigService) {
    this.secret = config.getOrThrow<string>('JWT_SECRET');
    this.accessTtl = config.getOrThrow<number>('ACCESS_TOKEN_TTL_SECONDS');
    this.mfaTtl = config.getOrThrow<number>('MFA_CHALLENGE_TTL_SECONDS');
  }

  get accessTtlSeconds(): number {
    return this.accessTtl;
  }

  signAccessToken(principal: Principal): string {
    const payload: Omit<AccessTokenClaims, 'aud'> = {
      sub: principal.id,
      tid: principal.tenantId,
      sid: principal.sessionId,
      typ: 'access',
      pt: principal.type,
      ...(principal.locationIds?.length ? { loc: principal.locationIds } : {}),
      ...(principal.staffKind ? { knd: principal.staffKind } : {}),
    };
    return jwt.sign(payload, this.secret, {
      algorithm: 'HS256',
      audience: principal.audience,
      issuer: ISSUER,
      expiresIn: this.accessTtl,
    });
  }

  /**
   * Restricted token issued when a password check succeeds but MFA is still
   * outstanding. It carries no session and unlocks only the MFA endpoints, so
   * a half-authenticated staff member cannot reach protected routes.
   */
  signMfaChallenge(
    staffUserId: string,
    tenantId: string,
    audience: Audience,
    step: 'ENROLL' | 'VERIFY',
  ): string {
    const payload: Omit<AccessTokenClaims, 'aud'> = {
      sub: staffUserId,
      tid: tenantId,
      typ: 'mfa',
      pt: 'STAFF',
      mfa: step,
    };
    return jwt.sign(payload, this.secret, {
      algorithm: 'HS256',
      audience,
      issuer: ISSUER,
      expiresIn: this.mfaTtl,
    });
  }

  /**
   * Verifies signature, expiry, issuer AND audience. Passing the expected
   * audience to the library means a token minted for another route group fails
   * verification outright rather than being decoded and checked afterwards.
   * Returns null on any failure — callers map that to a single generic error,
   * so nothing distinguishes "expired" from "forged" to an attacker.
   */
  verify(
    token: string,
    expectedAudience: Audience,
    expectedType: TokenType,
  ): AccessTokenClaims | null {
    try {
      const claims = jwt.verify(token, this.secret, {
        algorithms: ['HS256'],
        audience: expectedAudience,
        issuer: ISSUER,
      }) as AccessTokenClaims;
      if (claims.typ !== expectedType) return null;
      return claims;
    } catch {
      return null;
    }
  }
}
