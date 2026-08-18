import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { hash as argon2Hash, verify as argon2Verify } from '@node-rs/argon2';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

/**
 * Three different hashing strategies, because the inputs have very different
 * entropy and threat models:
 *
 *  - Passwords (low entropy, chosen by humans, long-lived) -> Argon2id, which
 *    is deliberately slow and memory-hard so offline cracking is expensive.
 *  - Bearer secrets: refresh tokens, invite tokens (256 bits of randomness,
 *    machine generated) -> SHA-256. There is nothing to brute force, so a slow
 *    KDF would only add latency. Hashing still means a database leak yields no
 *    usable tokens.
 *  - OTP codes (6 digits, ~20 bits, short-lived) -> HMAC-SHA256 with a
 *    server-side pepper. A plain hash would be trivially reversible by trying
 *    all million codes; the pepper lives outside the database, so an attacker
 *    with only the database cannot do that.
 */
@Injectable()
export class CryptoService {
  private readonly otpPepper: string;

  constructor(config: ConfigService) {
    this.otpPepper = config.getOrThrow<string>('OTP_PEPPER');
  }

  async hashPassword(plain: string): Promise<string> {
    return argon2Hash(plain);
  }

  async verifyPassword(hash: string, plain: string): Promise<boolean> {
    try {
      return await argon2Verify(hash, plain);
    } catch {
      // Malformed stored hash must read as "wrong password", never as a crash.
      return false;
    }
  }

  /** 256-bit URL-safe secret for refresh tokens and invite links. */
  generateOpaqueToken(): string {
    return randomBytes(32).toString('base64url');
  }

  hashToken(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }

  /** Numeric OTP code, zero-padded, uniformly distributed. */
  generateOtpCode(digits = 6): string {
    const max = 10 ** digits;
    // Rejection sampling: taking a raw value modulo `max` would bias the low
    // codes. Loop until the draw falls inside a whole number of intervals.
    const limit = Math.floor(0xffffffff / max) * max;
    let value: number;
    do {
      value = randomBytes(4).readUInt32BE(0);
    } while (value >= limit);
    return String(value % max).padStart(digits, '0');
  }

  hashOtpCode(code: string): string {
    return createHmac('sha256', this.otpPepper).update(code).digest('hex');
  }

  /** Constant-time comparison, so failures do not leak position information. */
  safeEquals(a: string, b: string): boolean {
    const bufA = Buffer.from(a, 'utf8');
    const bufB = Buffer.from(b, 'utf8');
    if (bufA.length !== bufB.length) return false;
    return timingSafeEqual(bufA, bufB);
  }
}
