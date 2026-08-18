# Note 0003 — Phase 2: identity, authentication and RBAC

**Status:** complete and verified (44 tests passing)
**Builds on:** note 0001 (tenancy and RLS foundation)
**Scope:** who a request is, and what that principal is allowed to do.

---

## 1. What this phase delivers

| Area | Delivered |
| --- | --- |
| Customer auth | OTP to phone or email; first successful verify creates the account |
| Staff auth | Invite-only accounts, password + TOTP MFA |
| Sessions | Refresh-token rotation with theft detection, immediate revocation |
| RBAC | Capability-based permissions across 5 seeded role templates |
| Audience isolation | Four token audiences that cannot cross |
| Audit | Append-only, hash-chained event log for privileged actions |

Endpoints now live:

```
/v1/auth/otp/request      POST   public   send a login code
/v1/auth/otp/verify       POST   public   verify code, create account on first use
/v1/auth/refresh          POST   public   rotate tokens
/v1/auth/logout           POST   customer revoke current session
/v1/me                    GET    customer profile
/v1/me                    PATCH  customer update profile
/v1/me/identifiers        GET    customer linked phone/email
/v1/me/sessions           GET    customer active sessions
/v1/me/sessions/:id       DELETE customer revoke a session (ACC-006)

/v1/ops/auth/invite/accept POST  public   set password from an invite
/v1/ops/auth/login         POST  public   password step
/v1/ops/auth/mfa/enroll    POST  mfa-challenge  get a TOTP secret
/v1/ops/auth/mfa/verify    POST  mfa-challenge  complete MFA, get tokens
/v1/ops/auth/refresh       POST  public
/v1/ops/auth/logout        POST  staff
/v1/ops/auth/me            GET   staff    roles, locations, capabilities

/v1/ops/staff              GET   staff.read
/v1/ops/staff/invite       POST  staff.manage
/v1/ops/staff/:id/activate PATCH staff.manage
/v1/ops/staff/:id/suspend  PATCH staff.manage
/v1/ops/staff/:id/revoke   PATCH staff.manage
/v1/ops/staff/:id/roles    PATCH staff.manage
```

---

## 2. Concepts, for anyone new to this

**Authentication vs authorisation.** Authentication answers *who are you*
(a token proves identity). Authorisation answers *what may you do*
(capabilities). They are separate guards here, in that order, and the order
matters — see §4.2.

**Access token vs refresh token.** The access token is a short-lived
(15 minute) signed pass sent with every request. The refresh token is a
long-lived secret used only to obtain new access tokens. Splitting them means
the credential that travels constantly is the one worth least if stolen.

**JWT (JSON Web Token).** A JSON payload plus a signature. The server can
verify it without a database lookup, because the signature proves the server
issued it. Anyone can *read* a JWT — it is signed, not encrypted — so it must
never carry secrets.

**OTP (one-time password).** A short numeric code sent to a phone or email.
Possession of the channel is the proof of identity. There is no password to
choose, forget, or reuse from another site.

**TOTP (time-based one-time password).** The 6-digit rotating code in an
authenticator app. Server and app share a secret and both derive the same code
from the current time, so it works offline and each code is short-lived.

**Capability.** A named permission such as `staff.manage`. Roles are bundles of
capabilities; staff hold roles. Code asks "does this principal have
`staff.manage`?" rather than "is this principal an admin?", so permissions can
be re-bundled without touching route code.

---

## 3. Schema added

Migration `0002_audit.sql`:

- `audit_event` — append-only, per-tenant hash chain.

Migration `0003_identity.sql`:

- `customer`, `customer_identifier`, `otp_challenge`
- `staff_user`, `staff_credential`, `staff_invite`, `staff_role`
- `role`, `capability`, `role_capability`
- `session`

Migration `0004_capabilities_and_role_templates.sql`:

- 46 capability keys, taken from the Capability column of the backend
  specification §2 endpoint tables.
- `provision_tenant_roles(tenant_id)` — creates the five standard roles for a
  tenant, idempotently. Called by the dev seed now and by super-admin tenant
  provisioning later.

Every tenant-scoped table carries its RLS policy and grants in the same
migration, and `test/rls-coverage.spec.ts` fails the build otherwise. The grant
allowlist in that test was extended for all new tables, so an over-broad grant
in a future migration is caught mechanically.

---

## 4. Architectural decisions

### 4.1 Customers and staff are separate tables

Not one `user` table with a `type` column. They have different lifecycles,
different account-creation paths (self-service vs invite-only, ACC-004),
different personal-data retention, and different token audiences. Keeping them
apart makes "a customer record acquires staff privileges" structurally
impossible rather than a bug waiting to be written (spec §3.10.10).

### 4.2 Audience is enforced before capability

Each route group is a distinct token audience: `customer`, `staff`, `device`,
`so` (spec §1.2). The audience is passed to the JWT verifier itself, so a
customer token presented to an operations route fails signature verification
outright — it is not decoded and then checked.

This ordering is the point. If capabilities were checked first, a
misconfigured capability could let a customer token reach staff functionality.
With audience first, a capability mistake can only ever widen access *within*
one persona group, never across them. The test asserts the customer-token case
returns 401 (authentication), not 403 (authorisation), which is the observable
proof that rejection happened at the earlier gate.

### 4.3 Stateless access tokens, stateful sessions — and a per-request check

Access tokens are self-contained JWTs; refresh tokens are random strings stored
as hashed `session` rows.

The textbook trade-off is that revoking a session cannot take effect until the
access token expires. That was not acceptable here: PRD §12 requires a stolen
staff device to lose access on revocation, and ACC-006 lets a user kill a
session from their own account page. A 15-minute window of continued access
after "revoke" would not honour either.

So the guard verifies the session row on every authenticated request. The cost
is one indexed lookup inside the transaction the request already opens for RLS.
That is a deliberate trade of a little latency for correct revocation
semantics, and it is the kind of decision worth revisiting only with
measurements — caching is easy to add later, and impossible to add safely if
the semantics were wrong from the start.

### 4.4 Capabilities are read from the database, not baked into the token

A token could carry its capabilities and save a query. It would also go stale:
suspending or re-scoping staff is routine (ACC-004), and a permission change
that only applies "whenever the token happens to expire" is a security bug with
a delay fuse. Capabilities are therefore resolved per request, and a suspended
account resolves to none at all. A test asserts a role change takes effect on
the very next request with the same token.

### 4.5 Three hashing strategies, chosen by threat model

| Input | Method | Why |
| --- | --- | --- |
| Passwords | Argon2id | Low entropy, human-chosen, long-lived — must be slow and memory-hard to resist offline cracking |
| Refresh and invite tokens | SHA-256 | 256 bits of machine randomness; nothing to brute force, so a slow KDF only adds latency |
| OTP codes | HMAC-SHA256 with a server-side pepper | Only ~20 bits: a plain hash is reversible by trying all million codes. The pepper lives outside the database, so a database leak alone does not permit that |

Using one method for all three would be wrong in at least one direction: either
OTP verification becomes needlessly slow, or password hashes become crackable.

### 4.6 MFA requirement is data, not code

`role.requires_mfa` is a column. Which roles need MFA is an **open decision**:
ACC-005 mandates it for super-admin, PRD §14 says "privileged roles" without
defining them, and spec §2.2 proposes LMAX admin and theater manager while
explicitly asking for confirmation. Encoding the proposal as a column means the
answer can change by configuration rather than by code change — the project's
standing rule that unresolved decisions must not be silently hardcoded.

### 4.7 MFA enrolment cannot be skipped

When a role requires MFA and the account has not enrolled, login returns a
restricted **challenge token** rather than a session. That token opens only the
two MFA endpoints. So a staff member who has a valid password but no second
factor cannot reach any protected route — a test asserts the challenge token is
rejected by `/v1/ops/auth/me`.

Re-enrolment on an already-enrolled account is refused, because otherwise
anyone holding the password could replace the second factor and defeat it.
Resetting MFA is an administrative action.

### 4.8 Secrets are referenced, not stored

`staff_credential.totp_secret_ref` holds a reference (`inline:...` in
development) rather than the secret itself, because PRD §8.2 requires secrets in
secret storage. Production swaps the resolver for a secret manager and existing
rows keep working, because callers only ever handle the reference.

### 4.9 Messaging is a port with a logging adapter

OTP codes and invite links need SMS and email, but PRD §18.3.6 lists messaging
channels, consent, provider and sender arrangements as **decisions required
before build**. Picking a provider now would mean inventing that answer.

The `MessagingPort` interface exists so the flows can be built and tested; the
development adapter logs the message (with the recipient masked) and retains it
in memory so tests can read the code. Codes are deliberately *not* returned in
API responses even in development — a "dev mode" that returns login codes is one
misconfigured environment variable away from handing them out in production.

### 4.10 No account enumeration

`POST /v1/auth/otp/request` returns an identical response whether or not the
identifier is registered, and staff login returns one indistinguishable error
for unknown email, wrong password, suspended account and unaccepted invite.
Login also runs a dummy Argon2 verification when the account does not exist, so
the *timing* does not leak what the status code hides. Both properties are
asserted by tests.

---

## 5. Bugs found during this phase

Five, of which three were security-relevant. Each is recorded because the class
of mistake generalises.

### 5.1 Rolled-back attempt counter defeated the OTP brute-force cap

**Symptom:** after five wrong codes, the stored attempt count was still `0`.

**Cause:** the attempt counter was incremented inside the transaction, and then
the transaction threw `OtpInvalidError` to return the error. The throw rolled
the transaction back — including the increment. Every wrong guess was free, so
the attempt cap never engaged and a 6-digit code could be brute-forced.

**Fix:** the transaction now *returns* a failure outcome instead of throwing, so
it commits the counter and the challenge burn; the error is raised after the
commit.

**The general rule:** a security control that records something about a failed
attempt cannot be written inside a transaction that the failure aborts. Ask of
any state change: does this need to survive the error it accompanies?

### 5.2 The same bug in refresh-token theft detection

**Symptom:** after a reused refresh token was detected and "all sessions
revoked", the rotated token still worked.

**Cause:** identical shape — `revokeAllForPrincipal` ran inside the transaction,
then the code threw `REFRESH_REUSED`, rolling the revocation back. The breach
response was reported but never applied.

**Fix:** the transaction returns the breach; revocation runs in its own
committed transaction before the error is thrown.

Two independent instances of one mistake in one phase is a signal, which is why
it is written down as a rule rather than as two fixes.

### 5.3 Clock skew between the application and the database

**Symptom:** the second OTP request for any identifier returned 429, even with
the resend cooldown configured to zero.

**Cause:** `otp_challenge.created_at` is set by PostgreSQL's `now()`, but the
cooldown compared it against Node's `Date.now()`. The database container's clock
ran a few milliseconds ahead of the host, so the elapsed time computed as
*negative*, and `elapsed < 0` was true — every request looked like it had
arrived before the previous one.

**Fix:** the cooldown and the hourly window are now evaluated inside SQL against
the database's own `now()`. The session-liveness check in the auth guard was
moved into SQL for the same reason.

This restored an invariant the project had already written down — "DB `now()` is
the only clock" — and then violated in new code. Clock skew of a few
milliseconds is normal and permanent; code must not assume two machines agree.

### 5.4 UUID version validation rejected our own identifiers

**Symptom:** assigning a location scope to a staff member returned 400.

**Cause:** the DTO used `@IsUUID('4')`, but every identifier in this system is
**UUIDv7** (chosen in Phase 0 for time-ordering). A version-4 assertion rejects
a valid v7 identifier.

**Fix:** validate without a version argument. Worth noting that `ParseUUIDPipe`
without a version was already correct, which is why only the array-valued fields
failed — the bug was invisible on single-id routes.

### 5.5 Undeclared dependency surfaced by pnpm

`express` was imported directly but only present transitively via
`@nestjs/platform-express`. npm's flat layout had made this work; pnpm's strict
resolution refused it. Fixed by declaring `express` and switching to
`import type` where only its types are used (which also stops the transpiler
emitting a runtime `require`).

This is the strictness described in note 0002 §4.1 doing exactly what it was
chosen to do — catching a latent packaging error before deployment rather than
after.

---

## 6. Tests and what they prove

44 tests across 5 files, all against real PostgreSQL.

**`customer-auth.spec.ts` (13)** — account provisioned on first verify; the same
identifier reuses the account; the OTP code never appears in any response;
wrong codes are rejected and the challenge is burned after the cap (the test
reads the stored counter, so §5.1 cannot regress silently); per-identifier rate
limiting; identical responses for registered and unregistered identifiers;
malformed identifiers rejected; `/v1/me` requires a token; unknown body fields
rejected; session listing and immediate revocation; another customer's session
returns 404 rather than 403; refresh rotation with reuse treated as theft and
the whole family revoked; logout.

**`staff-auth.spec.ts` (13)** — no signup route exists; MFA-flagged roles get a
challenge and no session from a password alone; the challenge token cannot open
ordinary routes; wrong TOTP rejected; unknown email and wrong password are
indistinguishable; `/me` exposes roles, locations and capabilities; **a customer
token on an operations route fails with 401, proving audience rejection precedes
capability checks**; the full invite → accept → login flow; the invite token
never appears in a response; invite reuse rejected; counter staff denied
`staff.read` and `staff.manage` while the admin succeeds; suspension invalidates
a live session immediately and blocks re-login; a role change takes effect on the
next request with the same token; the audit chain is unbroken; and `app_role`
cannot UPDATE or DELETE `audit_event`.

**`rls.spec.ts` (10)**, **`rls-coverage.spec.ts` (4)**, **`http.spec.ts` (4)** —
as described in note 0001, extended with an append-only grant check and the
widened grant allowlist.

---

## 7. Deliberately not built yet

Recorded so the gaps are visible rather than assumed done:

- **Secondary identifiers** (`POST/DELETE /v1/me/identifiers`) — the schema and
  the `ADD_IDENTIFIER` OTP purpose exist; the endpoints do not. `app_role`
  intentionally has no DELETE grant on `customer_identifier` until the endpoint
  is written, following least privilege.
- **Password reset** (`/auth/password/forgot`, `/reset`) — needs real email
  delivery to be meaningful; the token flow mirrors invite-accept.
- **Second Origin users and the `/v1/super-admin` surface** — `staff_user.kind`
  and the `so` audience already support it; the routes belong with the
  super-admin phase.
- **Consents** (`/v1/me/consents`) — belongs with notifications (Phase 11).
- **Idempotency-Key handling** — no `[I]`-marked route exists yet; deferring it
  avoids shipping infrastructure that nothing exercises. It is required before
  seat locks and payments (Phases 4 and 6).
- **Device audience** — Phase 8, with scanner enrolment.

---

## 8. Verification

```
pnpm turbo run typecheck   -> pass
pnpm turbo run build       -> pass
pnpm turbo run test        -> 44 passed (5 files)
pnpm --filter @lmax/backend migrate  -> 0002, 0003, 0004 applied
```

Manual smoke against the running server confirmed: health 200; OTP request
returns only `{"expires_in":300}` with the code appearing solely in the
messaging log as `to=+9***78` (masked); malformed identifier 400
`IDENTIFIER_INVALID`; `/v1/me` without a token 401; staff login returning an
MFA challenge rather than a session; wrong password 401 `INVALID_CREDENTIALS`;
`/v1/ops/auth/signup` 404; unknown host 404 `TENANT_UNKNOWN_HOST`.

**Dev credentials** (development only, created by `pnpm seed:dev`):
`admin@lmax.local` / `dev-password-change-me`, role `LMAX_ADMIN`, MFA required —
so logging in returns an enrolment challenge and needs an authenticator app to
complete.

---

## 9. Open decisions touched by this phase

None resolved in code; all carried forward.

1. **Customer email auth** — spec §1.4 implements OTP for both phone and email
   as "the lower-risk reading" of ACC-001; whether email should be
   password-based, and whether phone or email is mandatory, needs confirmation.
2. **Which roles require MFA** — implemented as configuration (§4.6).
3. **Password policy** — the PRD specifies none; a 12-character minimum with no
   composition rules is the current default.
4. **OTP parameters** — 5 per hour, 5 attempts, 5-minute expiry, 30-second
   resend cooldown. ACC-002 requires rate limiting but gives no values.
5. **Audit tamper-evidence bar** — a hash chain gives detection. Spec §3.9 flags
   that independently verifiable evidence, if required, must be confirmed.
