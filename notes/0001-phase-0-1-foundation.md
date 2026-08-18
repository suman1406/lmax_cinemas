# Note 0001 — Phase 0 + 1: project foundation, PostgreSQL, tenancy and Row Level Security

**Status:** complete and verified
**Covers:** the "walking skeleton" — the thinnest slice of the system that runs
end to end, from an HTTP request through to a tenant-isolated database query.

---

## 1. What this phase is, and why it came first

The LMAX platform is **multi-tenant**: one deployment serves multiple cinema
businesses (tenants). LMAX Cinemas is the first tenant; more can follow. The
single most important property of the whole system is that **no tenant can ever
see another tenant's data** (PRD §3.2).

There were two candidate starting points:

- Start with **seat locking**, the hardest algorithm in the product.
- Start with **tenant isolation**, the foundation every query sits on.

Tenant isolation was chosen. The reasoning is about the cost of being wrong
later, not about difficulty:

- Seat locking is *local*. It is a hard problem, but it lives inside one module
  and can be dropped in later without touching anything else.
- Tenant isolation is *global*. It touches every query ever written. Adding it
  to a codebase that already has hundreds of queries written without it means
  auditing all of them by hand, forever, and hoping none are missed.

So the foundation was built first, and it was built so that isolation is
enforced by the **database**, not by application code that a developer could
forget to write.

---

## 2. The technology choices

### 2.1 NestJS

NestJS is a structured Node.js server framework. It provides modules,
dependency injection, and a well-defined request pipeline (middleware → guards
→ interceptors → handler → filters). The backend specification (§4.1) mandates
a fixed pipeline for every endpoint, so a framework with pipeline stages built
in is a direct fit.

Two entry points are planned from the same codebase: an **API process** and a
**worker process** (for background jobs like webhook processing and expiring
seat holds). Only the API process exists so far.

### 2.2 Kysely instead of a full ORM

**What an ORM is:** a library that maps database tables to objects and
generates SQL for you (Prisma, TypeORM). It hides SQL.

**What Kysely is:** a type-safe SQL *query builder*. You still write SQL
structure; TypeScript checks table and column names for you.

Kysely was chosen because every hard requirement in this project is a
*PostgreSQL-level* mechanism:

- Row Level Security policies
- `SET LOCAL` session variables
- column-level `GRANT`s
- `BEFORE UPDATE` triggers
- conditional `UPDATE ... RETURNING` with row-count checks (seat locking)

Full ORMs want to own the schema and typically fight all of these — some cannot
express them at all. A query builder keeps SQL as the source of truth and still
gives type safety.

### 2.3 Hand-written SQL migrations

**What a migration is:** a numbered file describing a change to the database
structure. Running migrations in order takes an empty database to the current
schema. This makes the database reproducible.

Migrations here are plain `.sql` files in `apps/backend/migrations/`, applied by
a small runner (`scripts/migrate.ts`). No ORM generates them.

Rules that matter:

- **Forward-only.** No "down" migrations. Rolling back production schema
  automatically is more dangerous than writing a corrective migration.
- **Each migration runs in its own transaction**, so a failure leaves no partial
  schema.
- **An advisory lock** (`pg_advisory_lock`) guards the run, so two processes
  starting at once (e.g. CI and a developer) cannot apply the same migration
  twice.
- **A table's security travels with the table.** A migration that creates a
  tenant table must also create its RLS policy and its grants *in the same
  file*. A test enforces this (see §8.2).

### 2.4 PostgreSQL 18 in Docker

**What Docker gives us:** the exact same PostgreSQL version on every machine
and in CI, started with one command, with no local installation.

PostgreSQL 18 specifically, because it provides a built-in `uuidv7()` function.

**Why UUIDv7 for identifiers:** a sequential id (1, 2, 3...) leaks information —
anyone can guess neighbouring ids and can estimate how many records exist. The
specification requires non-sequential public ids (spec §3.10.9). A plain random
UUID (v4) solves the leak but is bad for database performance, because rows get
inserted in random index positions. **UUIDv7 is time-ordered**: it is random
enough to be unguessable, but sorts roughly by creation time, so inserts stay
efficient. Best of both.

`docker-compose.yml` also mounts `db/init/`, which runs once when the database
volume is first created.

---

## 3. Database roles: two doors into the database

A **role** in PostgreSQL is a login/permission identity. This project uses two
application roles rather than one (spec §1.3):

| Role | Used by | Sees |
| --- | --- | --- |
| `lmax_app` | every tenant-scoped request | only the current tenant's rows, enforced by RLS |
| `lmax_superadmin` | only the `/v1/super-admin` surface | all tenants (`BYPASSRLS`) |

The application opens a **separate connection pool per role**. Ordinary request
handling physically cannot reach the bypass role — it is not merely a policy,
it is a different database connection with different privileges.

Cross-tenant access by super-admin is therefore always *deliberate*: it happens
on a different connection and requires an explicit `tenant_id` parameter. It can
never happen by accident because someone forgot a `WHERE` clause.

Group roles (`app_role`, `superadmin_role`) hold the actual table grants; the
login roles are members of them. This means production can provision its own
login roles with real secrets while grants stay defined in migrations.

---

## 4. Row Level Security — the core of this phase

### 4.1 What RLS is

Normally, if application code runs:

```sql
SELECT * FROM location;
```

it gets **every** row in the table. Filtering by tenant is the programmer's
responsibility, and one forgotten `WHERE tenant_id = ...` is a cross-tenant data
leak.

**Row Level Security** moves that filter into the database. Once a policy is
attached to a table, PostgreSQL silently adds the filter to every query, for
every user, no matter how the query was written. Application code *cannot*
opt out.

### 4.2 How the tenant is communicated to the database

The policy needs to know which tenant is "current". PostgreSQL supports
**session settings** — named values attached to a connection — and
`SET LOCAL` scopes such a value to the **current transaction only**.

The migration defines a helper:

```sql
CREATE OR REPLACE FUNCTION app_tenant_id() RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT NULLIF(current_setting('app.tenant_id', true), '')::uuid
$$;
```

The policy then reads:

```sql
CREATE POLICY location_tenant_isolation ON location
  USING (tenant_id = app_tenant_id())
  WITH CHECK (tenant_id = app_tenant_id());
```

- `USING` filters which rows can be **read/updated/deleted**.
- `WITH CHECK` validates rows being **inserted/updated** — this is what stops a
  tenant from writing a row *labelled as belonging to someone else*.

**Fail-closed design:** the `true` argument to `current_setting` means "return
NULL instead of raising an error if this setting is missing". If no tenant
context was set, `app_tenant_id()` is NULL, `tenant_id = NULL` is never true,
and the query returns **zero rows**. A bug that forgets to set the tenant
produces an empty result, never someone else's data. Failing safe matters more
than failing loudly.

### 4.3 `FORCE ROW LEVEL SECURITY`

By default, a table's owner is exempt from its own RLS policies. `FORCE ROW
LEVEL SECURITY` removes that exemption, so policies apply to everyone except
roles explicitly granted `BYPASSRLS`. Without `FORCE`, isolation could quietly
depend on which role happens to own the table.

### 4.4 Location scoping

Some staff are restricted further, to specific cinema locations — counter
staff, gate validators, theater managers (spec §1.3.4). A second setting,
`app.location_ids`, supports this:

```sql
CREATE OR REPLACE FUNCTION app_has_location_access(loc uuid) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT NULLIF(current_setting('app.location_ids', true), '') IS NULL
      OR loc = ANY (string_to_array(current_setting('app.location_ids', true), ',')::uuid[])
$$;
```

Deliberate asymmetry from the tenant rule: **absent means unrestricted** here.
Tenant-wide principals (LMAX admin) carry no location list, and location-scoped
personas always carry one. The helper exists and is tested now; it is applied to
tables in a later phase, when location-scoped tables (screens, shows, seats)
are created.

---

## 5. UnitOfWork — where `SET LOCAL` actually happens

`apps/backend/src/core/database/unit-of-work.ts`

```ts
async withTenant<T>(ctx: TenantContext, fn: (trx: Transaction<DB>) => Promise<T>): Promise<T> {
  return this.db.transaction().execute(async (trx) => {
    await sql`SELECT set_config('app.tenant_id', ${ctx.tenantId}, true)`.execute(trx);
    ...
    return fn(trx);
  });
}
```

Three things are happening, each for a reason:

1. **A transaction is opened.** Even for reads. This is required, because the
   tenant setting must be transaction-scoped.
2. **`set_config(..., true)` is issued.** The third argument `true` means
   "local" — this is the parameterised form of `SET LOCAL`. The literal
   `SET LOCAL` statement cannot take a bind parameter, and building it by string
   concatenation would risk SQL injection.
3. **The transaction handle is passed to the callback.** Repositories receive
   `trx` as an argument. There is deliberately no way to run a tenant-scoped
   query *outside* this wrapper, so "did someone forget to set the tenant?"
   stops being a question a reviewer has to ask.

**Why transaction scope is critical:** connections are pooled and reused between
requests. If the tenant setting persisted on the connection, request B could
inherit request A's tenant and read the wrong data. Because the setting is
local, `COMMIT` or `ROLLBACK` discards it. A test proves this (§8.1).

The cost is that every request runs in a transaction. This is acceptable —
transactions are kept short, and this pattern remains compatible with
transaction-mode connection poolers such as PgBouncer.

---

## 6. The request pipeline

Specification §4.1 defines the order of stages. Implemented so far:

```
correlation id
  → tenant resolution (public routes: Host header → tenant_domain)
  → [later phases: authentication, capability guard, rate limit,
     idempotency, validation]
  → HANDLER
  → [later: visibility filter, audit event]
  → error envelope
```

### 6.1 Correlation id and request context

Every request gets a **correlation id** — a unique value that ties together all
logs, database work and downstream calls for that one request. When something
fails in production, it is the string that lets you find everything related to
that failure.

`CorrelationMiddleware` reuses a caller-supplied `x-correlation-id` if it looks
safe, otherwise generates a UUIDv7, echoes it in the response header, and stores
it in **AsyncLocalStorage**.

**What AsyncLocalStorage is:** Node.js is single-threaded and asynchronous, so
there is no thread-local storage to hang per-request data on. AsyncLocalStorage
provides the equivalent — a value stored at the start of a request stays
reachable from any async function called during that request, without being
threaded through every function signature.

Incoming ids are validated against `/^[\w.-]{8,64}$/` before use, so a caller
cannot inject arbitrary content into log lines.

### 6.2 Tenant resolution from the Host header

Public catalogue routes carry no token — a customer browsing showtimes has not
logged in. The tenant is therefore resolved from the **hostname** of the
request, via the `tenant_domain` table (spec §1.3.3).

`TenantHostMiddleware` looks up the host and, if it is unknown, **rejects the
request before routing** with 404 `TENANT_UNKNOWN_HOST`.

`tenant_domain` has a deliberate, documented exception to the isolation rule:
its `SELECT` policy is `USING (true)`. This is necessary because the lookup
happens *before* any tenant context exists — it is the very query that
establishes the context. The exposure is acceptable and bounded: the table maps
public hostnames to tenant ids, which is not confidential, and `app_role` holds
**no** INSERT/UPDATE/DELETE grant on it, so writes remain super-admin only.

Positive lookups are cached for 60 seconds. Negative lookups are deliberately
*not* cached, so a newly configured hostname works immediately.

### 6.3 Error handling: 404, never 403

`AppExceptionFilter` converts every error into one shape:

```json
{ "error": { "code": "NOT_FOUND", "message": "...", "correlation_id": "..." } }
```

Two rules drive this design:

1. **A record belonging to another tenant returns 404, not 403** (spec §1.3.6).
   403 means "this exists, but you may not see it" — which confirms existence.
   An attacker could iterate identifiers and map out another tenant's records
   from the difference between 403 and 404. Returning 404 for both cases leaks
   nothing.
2. **Error bodies are part of the data-visibility surface.** The PRD (§5.4,
   §15.1) requires that fields hidden from a tenant are not recoverable through
   *error messages*, among other channels. So errors carry a stable code and a
   safe message — never internal state. Unexpected exceptions are logged
   server-side with the correlation id and returned as a generic `INTERNAL`.

---

## 7. Money handling (groundwork, no money tables yet)

No financial tables exist yet, but one boundary rule is already in place
because retrofitting it later would be error-prone.

**Money is stored as `BIGINT` integer paise** — never floating point. Floating
point cannot represent decimal fractions exactly; repeated arithmetic drifts,
and financial records must reconcile exactly (PAY-009).

The PostgreSQL driver returns `BIGINT` (int8) as a **string** by default, to
avoid silent precision loss. `database.module.ts` registers a parser that
converts it to a number *with an assertion*:

```ts
types.setTypeParser(types.builtins.INT8, (value: string): number => {
  const n = Number(value);
  if (!Number.isSafeInteger(n)) {
    throw new Error(`int8 value outside JS safe integer range: ${value}`);
  }
  return n;
});
```

JavaScript safely handles integers up to about 9×10¹⁵; in paise that is roughly
90 trillion rupees, far beyond any real value. The assertion means that if that
assumption is ever violated, the system **fails loudly instead of silently
corrupting a monetary amount**. JavaScript `BigInt` is never allowed to reach a
response, because `JSON.stringify` throws on it.

---

## 8. Tests, and what they actually prove

Tests run against a **real PostgreSQL database**, not mocks. This is not
optional here: RLS policies, grants and triggers are database behaviour, and a
mock would happily "pass" while production leaks data.

`test/global-setup.ts` drops and recreates the `lmax_test` database and runs all
migrations before the suite. Every run therefore tests the exact schema,
policies and grants that migrations produce.

### 8.1 `test/rls.spec.ts` — isolation (10 tests)

These deliberately run **raw queries as `lmax_app`**, bypassing the service
layer, so they prove the database enforces isolation even when application code
is wrong.

| Test | What it proves |
| --- | --- |
| no tenant context → zero rows | fail-closed: a missing tenant leaks nothing |
| tenant A lists locations | A sees only its own rows |
| fetch B's row by id from A | direct id lookup returns nothing — ids cannot be probed |
| INSERT labelled as B from A | rejected by `WITH CHECK` (error `42501`) |
| UPDATE B's row from A | affects 0 rows; B's data verified unchanged afterwards |
| read `tenant` table | A sees exactly its own tenant row |
| INSERT into `tenant_domain` | rejected — `app_role` has no write grant |
| super-admin reads both tenants | `BYPASSRLS` works as intended |
| `app_has_location_access` | unrestricted when unset, correctly scoped when set |
| context after transaction ends | **the pooled-connection leak test** — after a `withTenant` call completes, the same pool fails closed again |

### 8.2 `test/rls-coverage.spec.ts` — the structural gate (3 tests)

This is the test that keeps the foundation from eroding as the schema grows.

It queries PostgreSQL's own catalogue (`pg_class`, `pg_policies`) and asserts
that **every table with a `tenant_id` column** has RLS enabled, forced, and at
least one policy. It is not a hard-coded list — a future migration that adds a
tenant table and forgets its policy fails the build automatically, with no
reviewer needing to notice.

It also asserts `app_role`'s grants match an exact allowlist, so an
over-broad grant (for example `UPDATE` on an append-only financial table in a
later phase) fails immediately.

### 8.3 `test/http.spec.ts` — pipeline smoke (4 tests)

Boots the real application and checks `/health`, correlation-id generation and
echo, unknown-host rejection, and known-host pass-through.

---

## 9. Bugs found during this phase, and their fixes

Recorded because each represents a class of mistake worth recognising.

### 9.1 Tests silently ran against the development database

**Symptom:** the "known host passes through to routing" test failed, reporting
`TENANT_UNKNOWN_HOST` for a host the test had just seeded.

**Cause:** `ConfigModule.forRoot()` reads configuration when `AppModule` is
**first imported**. The test set `process.env` inside `beforeAll`, which runs
*after* imports are resolved. The overrides were too late, so the app loaded
`.env` and connected to the development database — where the test's seed row did
not exist.

**Why it matters beyond the failing test:** a test suite that unknowingly points
at the developer database is dangerous. Its "passes" mean nothing, and its
setup/teardown can destroy real local data.

**Fix (final form):** test environment variables are declared in
`vitest.config.ts` under `test.env`, which is applied before any test module is
imported, and `AppModule` is loaded with `ignoreEnvFile` under `NODE_ENV=test`
so the developer `.env` cannot bleed in. The test file now uses an ordinary
static import.

The passing `http.spec.ts` is itself the evidence: the host it seeds exists only
in `lmax_test`, so the test can only pass if the app is connected there.

### 9.2 Dependency injection silently broke outside the test runner

**Symptom:** all 17 tests passed, but the running server returned 500 on `/v1`
routes: `Cannot read properties of undefined (reading 'resolveHost')` — an
injected service was `undefined`.

**Cause:** the dev server ran through `tsx`, which compiles with **esbuild**.
esbuild does not emit `emitDecoratorMetadata`. NestJS uses that metadata to
discover constructor parameter types for injection. Without it, Nest had nothing
to inject and passed `undefined`. Tests passed because vitest was configured
with the **SWC** plugin, which *does* emit decorator metadata.

**Why it matters:** the test and runtime toolchains disagreed, so tests could
not detect a whole class of runtime failure. That is worse than the bug itself.

**Fix:** dev and build moved to the NestJS CLI (`nest start --watch`,
`nest build`), which compiles with `tsc` and emits decorator metadata. The
alternative — writing `@Inject()` on every constructor parameter — would have
worked around one symptom while leaving the toolchain mismatch in place.

### 9.3 A type error hidden from the test runner

**Symptom:** found later, when a `typecheck` task was added during the monorepo
work (note 0002): `Cannot find module '../src/app.module'`.

**Cause:** an interim fix for §9.1 used a dynamic `await import(...)`. Under
`module: NodeNext`, dynamic imports follow ESM resolution rules, which require a
file extension. Vitest never surfaced it because SWC **transpiles without type
checking** — a deliberate speed trade-off in most modern test runners.

**Lesson:** a passing test suite is not a substitute for type checking. Both now
run in CI. The dynamic import was removed entirely by the §9.1 final fix.

---

## 10. Why TypeScript 6 and the Nest CLI

**TypeScript 7** is a ground-up rewrite of the compiler in Go, dramatically
faster than the JavaScript implementation. It initially ships the `tsc`
executable **only** — the programmatic compiler API is expected to return in
7.1.

The NestJS CLI *uses that programmatic API* to compile, so with TypeScript 7
installed `nest build` fails with an explicit message recommending TypeScript 6.

TypeScript 6 is therefore pinned deliberately (`"typescript": "^6.0.3"`), not
by neglect. This is a temporary constraint tied to a specific tooling gap:
**revisit when TypeScript 7.1 restores the compiler API.**

A related, smaller adjustment: `tsconfig.json` uses
`module`/`moduleResolution: NodeNext`, because TypeScript 6 removed the legacy
`node10` resolution mode.

---

## 11. Current state

**Working and verified:** PostgreSQL 18 in Docker with dev roles; two
migrations (roles/helpers, tenancy); the migration runner; tenant, tenant_domain
and location tables with RLS, `FORCE`, and grants; two connection pools on two
roles; `UnitOfWork` with transaction-scoped tenant context; correlation context;
host-based tenant resolution; the error envelope; `/health`; and 17 passing
integration tests.

**Not built yet (next phases, in order):** authentication and RBAC (Phase 2),
catalogue and shows (Phase 3), seat inventory and locking (Phase 4), pricing
(Phase 5), bookings/payments/tickets (Phase 6), then counter sales, scanning,
rules, invoicing and reporting.

**Deliberately deferred:** audit-event and idempotency tables — planned as part
of this foundation, they are better implemented alongside the first mutating
endpoints in Phase 2, where their behaviour can be tested against real writes
rather than in isolation.
