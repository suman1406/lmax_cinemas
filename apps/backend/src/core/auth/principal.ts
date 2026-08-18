/**
 * Token audiences (spec §1.2). Each route group is a separate audience, and a
 * token issued for one is rejected at the guard before any capability check —
 * so a customer token can never reach staff functionality even if a capability
 * were misconfigured.
 */
export const AUDIENCES = ['customer', 'staff', 'device', 'so'] as const;
export type Audience = (typeof AUDIENCES)[number];

export type PrincipalType = 'CUSTOMER' | 'STAFF' | 'DEVICE';

/** Token kinds. `mfa` is a restricted token that only unlocks MFA endpoints. */
export type TokenType = 'access' | 'mfa';

export interface Principal {
  type: PrincipalType;
  id: string;
  tenantId: string;
  audience: Audience;
  sessionId?: string;
  /** Present only for location-scoped staff; absent means tenant-wide. */
  locationIds?: string[];
  staffKind?: 'LMAX' | 'SO';
}

/** JWT payload. Claim names are short because tokens travel on every request. */
export interface AccessTokenClaims {
  sub: string;
  aud: Audience;
  /** tenant id */
  tid: string;
  /** session id */
  sid?: string;
  /** token type */
  typ: TokenType;
  /** location scope */
  loc?: string[];
  /** staff kind */
  knd?: 'LMAX' | 'SO';
  /** principal type */
  pt: PrincipalType;
  /** for typ='mfa': which step the challenge unlocks */
  mfa?: 'ENROLL' | 'VERIFY';
}
