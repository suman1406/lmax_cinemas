import { Injectable } from '@nestjs/common';
import { generateSecret, generateURI, verifySync } from 'otplib';

const INLINE_PREFIX = 'inline:';

/**
 * TOTP enrolment and verification.
 *
 * `staff_credential.totp_secret_ref` holds a REFERENCE to a secret rather than
 * the secret itself, because PRD §8.2 requires secrets to live in secret
 * storage. Development uses an `inline:` reference so the flow is testable
 * without external infrastructure; production replaces resolve/store with the
 * secret manager and existing rows keep working because callers only ever see
 * the reference.
 */
@Injectable()
export class TotpService {
  generateSecret(): string {
    return generateSecret();
  }

  toSecretRef(secret: string): string {
    return `${INLINE_PREFIX}${secret}`;
  }

  resolveSecret(ref: string): string | null {
    return ref.startsWith(INLINE_PREFIX) ? ref.slice(INLINE_PREFIX.length) : null;
  }

  /** otpauth:// URI for authenticator app enrolment (QR or manual entry). */
  buildUri(secret: string, accountName: string, issuer: string): string {
    return String(generateURI({ secret, label: accountName, issuer }));
  }

  verify(secret: string, token: string): boolean {
    try {
      return verifySync({ secret, token }).valid;
    } catch {
      return false;
    }
  }
}
