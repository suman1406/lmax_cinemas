# Note 0002 — Turborepo monorepo restructure

**Status:** complete and verified
**Scope:** repository layout and build tooling only. No backend behaviour was
changed. Phase 2 (authentication) has not started.

---

## 1. What changed

The repository moved from a single-project layout to a **monorepo**:

```
Before                          After
LMAX/                           LMAX/
├── .git/                       ├── apps/
├── README.md                   │   └── backend/      ← moved here, unchanged
└── backend/                    ├── packages/          ← empty, for shared code later
                                ├── notes/
                                ├── package.json       ← workspace root
                                ├── turbo.json         ← task pipeline
                                ├── pnpm-workspace.yaml
                                ├── .gitignore
                                └── README.md
```

Concretely:

1. `backend/` → `apps/backend/`, contents untouched (source, migrations,
   `db/init`, `docker-compose.yml`, tests, config).
2. Root workspace files added: `package.json`, `turbo.json`,
   `pnpm-workspace.yaml`, `.gitignore`.
3. Package manager switched from **npm to pnpm**; `package-lock.json` and the
   old `node_modules` were removed and dependencies reinstalled, producing
   `pnpm-lock.yaml`.
4. The backend package was renamed `lmax-backend` → `@lmax/backend` (scoped
   naming, conventional in workspaces, and the handle Turbo filters on).
5. Two scripts added to the backend for Turbo conventions: `dev` (alias of the
   existing `start:dev`) and `typecheck`. Convenience `db:up` / `db:down`
   scripts wrap the existing Docker commands.
6. The npm-specific `allowScripts` field was removed from the backend
   `package.json`; pnpm expresses the same thing as `onlyBuiltDependencies` in
   `pnpm-workspace.yaml` (see §4.3).

Nothing in `src/`, `migrations/`, `db/` or `test/` changed, apart from one
fix described in §6.

---

## 2. Why

Three applications are planned:

| App | Technology | Status |
| --- | --- | --- |
| `apps/backend` | NestJS API | exists |
| `apps/web` | web application | later |
| `apps/mobile` | **Flutter** (not React Native) | later |

Keeping them in one repository means a change that spans the API and its
clients is one commit, one review, one history — instead of coordinating
versioned releases across repositories. The alternative (separate repositories)
is only worth its coordination cost when teams need to release fully
independently, which is not the case here.

The structure is being put in place *now*, while there is exactly one app,
because moving a project is cheap today and disruptive once other apps depend
on its paths.

---

## 3. Beginner-friendly: what these tools actually are

### 3.1 Monorepo

One Git repository containing several projects that are developed together.
Each project keeps its **own** `package.json` and its own dependencies. It is
not one giant merged application.

### 3.2 pnpm workspaces

`pnpm-workspace.yaml` lists which directories are projects:

```yaml
packages:
  - "apps/*"
  - "packages/*"
```

pnpm then installs all of them from the root with one command and links any
internal dependencies together automatically.

pnpm stores each package version **once** on disk and hard-links it into each
project, so three apps sharing a dependency store it once rather than three
times. It is also stricter than npm: a project can only import packages it
actually declares. That strictness prevents a subtle class of bug where code
works locally because a dependency happened to be installed by something else,
then fails elsewhere.

### 3.3 Turborepo

A task runner for monorepos. Without it, "build everything" means remembering
which project to build first. `turbo.json` declares tasks and their
dependencies, and Turbo works out the order, runs independent work in parallel,
and **caches results**.

Caching is the main benefit as the repo grows: if nothing in a project changed,
its previous result is replayed instead of recomputed. `turbo build` on an
unchanged project takes milliseconds.

---

## 4. Architectural decisions

### 4.1 pnpm rather than npm workspaces

npm workspaces would also work. pnpm was chosen for disk efficiency across
multiple apps and, more importantly, for strict dependency resolution — an app
must declare what it imports. In a repo where a backend, a web app and shared
packages will coexist, accidental reliance on a hoisted dependency is a real
risk, and pnpm removes it structurally.

**Trade-off:** the strictness occasionally requires declaring a dependency that
npm would have provided implicitly. That is the intended behaviour, not
friction to work around.

### 4.2 Task graph design in `turbo.json`

```json
"build":     { "dependsOn": ["^build"], "outputs": ["dist/**"] },
"typecheck": { "dependsOn": ["^build"], "outputs": [] },
"test":      { "dependsOn": ["^build"], "cache": false, "env": [...] },
"dev":       { "cache": false, "persistent": true }
```

- `^build` means "build this project's **dependencies** first". Today the
  backend has no workspace dependencies, so it is a no-op — but it is the rule
  that makes `apps/web` depending on a shared package work correctly later
  without revisiting the config.
- `outputs: ["dist/**"]` tells Turbo what to cache and restore for `build`.
- **`test` is deliberately not cached.** Turbo's cache is keyed on file
  contents, and these tests depend on external state — a live PostgreSQL
  container. A cached "pass" could be replayed against a database that has since
  changed, reporting success without running anything. Correctness outweighs
  the speed gain here.
- The database URLs are declared in `test.env` so Turbo's cache key accounts for
  them, rather than silently ignoring an environment difference.
- `persistent: true` marks `dev` as a long-running watch process, so Turbo does
  not wait for it to "finish".
- `migrate`, `seed:dev`, `db:up`, `db:down` are `cache: false` — they change
  external state and must always actually run.

### 4.3 Install scripts

pnpm blocks package install scripts by default (a supply-chain safety measure:
an install script runs arbitrary code at install time). Two packages here
genuinely need theirs — `@swc/core` and `esbuild` compile native binaries used
by the test and build toolchain. They are allowlisted explicitly in
`pnpm-workspace.yaml`:

```yaml
onlyBuiltDependencies:
  - "@swc/core"
  - esbuild
```

Explicit allowlisting keeps the default protection for everything else.

### 4.4 Keeping `packages/` empty

A shared package is only worth creating when two or more apps genuinely share
code. Creating `packages/types` or `packages/config` speculatively adds
build-graph complexity with no consumer. `packages/README.md` records this and
explains how to add one when the need is real.

### 4.5 Docker stays inside `apps/backend`

`docker-compose.yml` belongs to the backend, so it moved with it. A useful
consequence: Docker Compose derives its project name from the containing
directory, which is still `backend`, so the existing container `lmax-db` and
volume `backend_lmax-db-data` were adopted as-is — **no database data was lost
and no re-initialisation was needed**. Verified: the container was still healthy
after the move and migrations reported "Up to date."

If a second app later needs its own service, this stays per-app rather than
becoming one root compose file, so each app remains independently runnable.

---

## 5. Beginner-friendly: how the three apps will fit together

```
LMAX/
├── apps/
│   ├── backend/   NestJS API + PostgreSQL. Owns all business rules,
│   │              tenant isolation and the database. The only component
│   │              that talks to PostgreSQL.
│   ├── web/       Browser app. Talks to the backend over HTTP only.
│   └── mobile/    Flutter app (Dart). Talks to the same HTTP API.
└── packages/      Shared TypeScript code, when a real need appears.
```

The important boundary: **clients never reach the database.** Every rule that
matters — tenant isolation, seat locking, pricing, payment verification — lives
in the backend, because a client can be modified by whoever runs it and can
never be trusted to enforce anything.

**Flutter is not a JavaScript project.** It uses Dart and its own package
manager (`pub`), so pnpm and Turbo do not manage its dependencies. It will live
in `apps/mobile/` for repository cohesion — shared history, shared issue
tracker, API changes and client updates in one commit. If Flutter tasks should
later be driven through Turbo, that is done by adding a thin `package.json`
whose scripts shell out to `flutter build` / `flutter test`. That is optional
and not needed yet.

Likely first shared package, when it is justified: a **generated API client**
(from the backend's OpenAPI schema) consumed by `apps/web`. Flutter would
generate its own Dart client from the same schema. The schema is the contract;
the generated clients are artefacts of it.

---

## 6. One real bug this restructure exposed

Adding a `typecheck` task immediately failed:

```
test/http.spec.ts(42,40): error TS2307: Cannot find module '../src/app.module'
```

This was a **pre-existing, latent** error, not something the move caused. The
test suite had never type-checked its own files: vitest compiles with SWC, which
transpiles *without* type checking, so the error was invisible.

The offending line was a dynamic `await import('../src/app.module')`, an interim
workaround for the configuration-timing bug in note 0001 §9.1. Under
`module: NodeNext`, dynamic imports follow ESM resolution rules, which require an
explicit file extension.

Rather than patch the extension, the workaround was removed and replaced with
the cleaner fix it should have had from the start: test environment variables
now live in `vitest.config.ts` under `test.env`, which vitest applies **before
any test module is imported**. That removes the timing problem at its source,
so the test file can use an ordinary static import.

```ts
// vitest.config.ts
env: {
  NODE_ENV: 'test',
  DATABASE_URL_APP: APP_URL,
  DATABASE_URL_SUPERADMIN: SUPERADMIN_URL,
},
```

**The general lesson, now enforced by tooling:** transpiling and type checking
are different things. A green test suite does not mean the code type-checks.
`typecheck` is now a first-class task alongside `build` and `test`.

---

## 7. Verification

All commands run from the repository root after the restructure.

| Check | Command | Result |
| --- | --- | --- |
| Dependencies install | `pnpm install` | 416 packages, both native postinstalls ran, `turbo 2.10.10` |
| Type checking | `pnpm turbo run typecheck` | pass (after the §6 fix) |
| Build | `pnpm turbo run build` | pass — `nest build` emits `dist/` |
| Docker/PostgreSQL | `docker compose ps` in `apps/backend` | `lmax-db` running and healthy, volume preserved |
| Migrations | `pnpm turbo run migrate` | "Up to date." — existing schema recognised |
| Tests | `pnpm turbo run test` | **17 passed (3 files)** |
| Runtime `/health` | `curl localhost:3000/health` | `200 {"status":"ok"}` |
| Tenant resolution | `curl localhost:3000/v1/nothing` | known host → 404 `NOT_FOUND`; unknown host → 404 `TENANT_UNKNOWN_HOST` |
| Turbo caching | second `turbo run build` | `FULL TURBO` — replayed from cache |

The test suite passing is also indirect proof the environment fix works: the
hostname `testhost.example` is seeded only into `lmax_test`, so the pass is only
possible if the application connected to the test database rather than the
developer database.

---

## 8. Known cosmetic issue

Test runs print a Vite warning:

> ESM syntax in a file loaded as CommonJS (`vitest.config.ts`)

It is a forward-compatibility notice about a future Vite default, not an error,
and nothing is broken. The fix (renaming config files to `.mts`, or setting
`"type": "module"`) touches module resolution across the backend and was not
worth bundling into a restructure that must not change behaviour. Worth doing as
its own small change later.
