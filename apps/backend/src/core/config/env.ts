import { z } from 'zod';

/** Dev/test-only fallbacks. Production must supply real secrets (see refine). */
const DEV_JWT_SECRET = 'dev-only-jwt-secret-not-for-production-use-32+';
const DEV_OTP_PEPPER = 'dev-only-otp-pepper-not-for-production';

const EnvSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().positive().default(3000),
    /** RLS-constrained pool for all tenant-scoped request handling. */
    DATABASE_URL_APP: z
      .string()
      .default('postgres://lmax_app:lmax_app@localhost:5432/lmax'),
    /** BYPASSRLS pool used only by /v1/super-admin routes. */
    DATABASE_URL_SUPERADMIN: z
      .string()
      .default('postgres://lmax_superadmin:lmax_superadmin@localhost:5432/lmax'),

    /** Signs access and MFA challenge tokens (HS256). */
    JWT_SECRET: z.string().min(32).default(DEV_JWT_SECRET),
    /**
     * Server-side secret mixed into OTP code hashes. A 6-digit code is only
     * ~20 bits, so a plain hash of it is reversible by brute force if the
     * database leaks. HMAC with a pepper held outside the database makes that
     * attack impossible without also compromising the application host.
     */
    OTP_PEPPER: z.string().min(16).default(DEV_OTP_PEPPER),

    ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().positive().default(900),
    REFRESH_TOKEN_TTL_SECONDS: z.coerce
      .number()
      .int()
      .positive()
      .default(60 * 60 * 24 * 30),
    MFA_CHALLENGE_TTL_SECONDS: z.coerce.number().int().positive().default(300),

    /** ACC-002: OTP abuse controls. The PRD gives no values; these are defaults. */
    OTP_TTL_SECONDS: z.coerce.number().int().positive().default(300),
    OTP_MAX_ATTEMPTS: z.coerce.number().int().positive().default(5),
    OTP_MAX_PER_HOUR: z.coerce.number().int().positive().default(5),
    OTP_MIN_RESEND_SECONDS: z.coerce.number().int().nonnegative().default(30),

    STAFF_INVITE_TTL_HOURS: z.coerce.number().int().positive().default(72),
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV !== 'production') return;
    // Fail at boot rather than silently running production on a public secret.
    if (env.JWT_SECRET === DEV_JWT_SECRET) {
      ctx.addIssue({
        code: 'custom',
        path: ['JWT_SECRET'],
        message: 'JWT_SECRET must be set explicitly in production',
      });
    }
    if (env.OTP_PEPPER === DEV_OTP_PEPPER) {
      ctx.addIssue({
        code: 'custom',
        path: ['OTP_PEPPER'],
        message: 'OTP_PEPPER must be set explicitly in production',
      });
    }
  });

export type Env = z.infer<typeof EnvSchema>;

export function validateEnv(config: Record<string, unknown>): Env {
  return EnvSchema.parse(config);
}
