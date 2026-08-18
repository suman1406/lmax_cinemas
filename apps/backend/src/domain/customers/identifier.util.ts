import { AppError } from '../../core/errors/app-error';

export type IdentifierKind = 'PHONE' | 'EMAIL';

export class InvalidIdentifierError extends AppError {
  constructor(message = 'Invalid identifier') {
    super('IDENTIFIER_INVALID', message, 400);
  }
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** E.164: leading +, country code, up to 15 digits total. */
const PHONE_RE = /^\+[1-9]\d{7,14}$/;

/**
 * Normalises before storage so the same person cannot end up with two accounts
 * by typing "User@Example.com" once and "user@example.com" the next time. The
 * uniqueness index is on the stored value, so normalisation is what actually
 * enforces one account per identifier.
 */
export function normalizeIdentifier(kind: IdentifierKind, raw: string): string {
  const trimmed = raw.trim();
  if (kind === 'EMAIL') {
    const value = trimmed.toLowerCase();
    if (!EMAIL_RE.test(value)) throw new InvalidIdentifierError('Invalid email address');
    return value;
  }
  // Strip spaces, dashes and brackets; keep the leading +.
  const value = trimmed.replace(/[\s()-]/g, '');
  if (!PHONE_RE.test(value)) {
    throw new InvalidIdentifierError(
      'Phone number must be in international format, e.g. +919876543210',
    );
  }
  return value;
}
