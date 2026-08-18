# LMAX Cinemas backend

Multi-tenant cinema booking platform backend (NestJS + PostgreSQL). This is
`apps/backend` in a pnpm + Turborepo monorepo; backend changes stay inside this
folder. Source of truth: `LMAX_PRD.pdf` and `SecondOrigin_Backend.pdf` (in the
owner's Downloads folder) — requirement IDs like INV-004, PAY-002, spec §3.3
refer to those. Engineering notes live in `notes/` at the repo root.

## Commands

Package manager is **pnpm** (not npm). Run from this directory, or from the
repo root via `pnpm turbo run <task>`.

- `pnpm db:up` — local Postgres 18 (first start also creates dev login roles from `db/init/`)
- `pnpm migrate` — apply SQL migrations from `migrations/` (plain SQL, numbered, forward-only)
- `pnpm seed:dev` — idempotent dev seed (tenant resolvable from `localhost`)
- `pnpm dev` — API on :3000 (watch mode)
- `pnpm typecheck` — `tsc --noEmit`; SWC/vitest do NOT type-check, so run this
- `pnpm test` — vitest; recreates `lmax_test` DB and runs migrations first (global setup)

Build/dev go through the Nest CLI (`nest build`/`nest start`), which compiles
with tsc and emits decorator metadata. Do not switch these to tsx/esbuild:
esbuild drops `emitDecoratorMetadata` and Nest DI silently injects `undefined`.
TypeScript is pinned to v6 because the Nest CLI needs the programmatic compiler
API that TS 7.0 does not ship (expected back in 7.1).

## Non-negotiable invariants (do not "simplify" these away)

1. **Tenant isolation is enforced by Postgres RLS**, not service code. Every
   tenant-scoped query runs inside `UnitOfWork.withTenant()`, which opens a
   transaction and applies `set_config('app.tenant_id', ..., true)` (SET
   LOCAL). No tenant data access outside that wrapper.
2. **Two DB roles / two pools**: `lmax_app` (RLS-constrained, `app_role`
   grants) for everything tenant-scoped; `lmax_superadmin` (BYPASSRLS) only
   for the `/v1/super-admin` surface with explicit tenant_id parameters.
3. **Every migration that creates a tenant table includes its RLS policy,
   FORCE RLS, and grants in the same file.** `test/rls-coverage.spec.ts` fails
   the build otherwise.
4. Cross-tenant misses return **404, never 403**.
5. **Money is BIGINT integer paise** (`_paise` columns). int8 → number parser
   with safe-range assertion lives in `database.module.ts`. Never float, never
   BigInt in a response, aggregates cast explicitly.
6. Mutability classes: **AO** (append-only, no UPDATE/DELETE grant),
   **IMV** (immutable values, only `status` updatable, trigger-enforced,
   every transition appends a `financial_state_event` row), **MUT** (ordinary).
7. Seat concurrency authority is the `seat_state` row (UNIQUE(show_id,
   seat_id)) with conditional UPDATE + row-count check; expiry is a predicate
   (`hold_expires_at > now()`), the reaper is hygiene only.
8. Ids are UUIDv7; timestamps are timestamptz; **DB `now()` is the only clock**.
   Never compare a database-generated timestamp against `Date.now()` — app and
   DB clocks drift by milliseconds and the comparison goes negative. Evaluate
   time windows in SQL. Also: never validate ids with `@IsUUID('4')` — our ids
   are v7.
9. **A state change that must survive the error it accompanies cannot live in
   the transaction that throws.** Failed-attempt counters, lockouts and
   breach revocations must be committed, then the error raised. Return an
   outcome from the transaction and throw outside it.
10. Auth: audience is verified before capabilities (a wrong-audience token is
   401, never 403); capabilities are read from the DB per request, never baked
   into a token; access tokens are short-lived JWTs but session liveness is
   checked per request so revocation is immediate.

## Layout

- `migrations/` — hand-written SQL, the real schema definition
- `src/core/` — cross-cutting: config, correlation (ALS), database (pools,
  UnitOfWork), tenancy (host→tenant resolution), errors (envelope filter),
  health
- `src/domain/`, `src/http/` — domain services and persona controllers
  (customer `/v1`, ops `/v1/ops`, scanner `/v1/scanner`, super-admin
  `/v1/super-admin`) as phases land
- `test/` — integration tests against real Postgres (`lmax_test`)

## Testing

Integration tests run against real PostgreSQL (`lmax_test`, recreated per run) —
RLS, grants and triggers cannot be verified against mocks. Test env vars are set
in `vitest.config.ts` under `test.env`, which applies before any test module is
imported; do not set them in `beforeAll` (ConfigModule reads the environment at
AppModule import time).

## Open decisions

Unresolved PRD/spec decisions (payment provider, refund policy, settlement
ownership, tax treatment, etc.) are tracked in the implementation plan and must
not be silently resolved in code.
