# LMAX Cinemas

Managed cinema booking platform — customer booking (web and Android), counter
sales, QR ticket validation, payments and operations administration.

Monorepo managed with [pnpm workspaces](https://pnpm.io/workspaces) and
[Turborepo](https://turborepo.com).

## Structure

```
apps/
  backend/     NestJS API + PostgreSQL (business rules, tenant isolation)
  web/         web application                      (not created yet)
  mobile/      Flutter application                  (not created yet)
packages/      shared code — empty until genuinely needed
notes/         engineering notes and decision records
```

Clients talk to the backend over HTTP only; the backend is the single component
that reaches the database.

## Prerequisites

- Node.js 22+
- pnpm 9 (`corepack enable`)
- Docker (for the local PostgreSQL 18 instance)

## Getting started

```bash
pnpm install
pnpm --filter @lmax/backend db:up
pnpm --filter @lmax/backend migrate
pnpm --filter @lmax/backend seed:dev
pnpm dev
```

The API then answers on http://localhost:3000 — check `GET /health`.

## Tasks

Run across the workspace from the root:

```bash
pnpm build        # turbo run build
pnpm test         # turbo run test
pnpm typecheck    # turbo run typecheck
pnpm dev          # turbo run dev (watch)
```

Target one app with `pnpm --filter @lmax/backend <script>`.

Tests need the database running; they use a separate `lmax_test` database that
is recreated and migrated on every run.

## Documentation

- `notes/` — what was built, why, and how it was verified. Start with
  [notes/README.md](notes/README.md).
- `apps/backend/CLAUDE.md` — backend invariants that must not be broken.

Product behaviour is defined by the PRD and backend specification documents,
which are the source of truth over any code comment or note.

## Implemented foundation and scope

This repository currently focuses on the backend foundation: tenant resolution and request context, PostgreSQL row-level security (RLS), Kysely-based database access, separate customer and staff authentication, staff administration, TOTP, health checks, audit and error-handling infrastructure.

- `apps/backend/src/core/`: tenancy, authorization, database/unit-of-work, tokens, audit and request context.
- `apps/backend/src/domain/` and `apps/backend/src/http/`: customer and staff authentication/administration.
- `apps/backend/test/`: HTTP, customer/staff auth and RLS verification.
- `notes/`: decisions on tenancy, database roles and the workspace restructure.

The backend establishes the technical foundation for the larger cinema product. The customer web app, mobile app, booking, payment and counter-ticket workflows are planned scope, not claims of completed features. Configure the local connection settings using `apps/backend/.env.example`; development connection strings are not production credentials. Use the isolated test database when running the backend test suite.
