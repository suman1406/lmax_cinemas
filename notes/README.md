# LMAX engineering notes

Running record of what was built, why it was built that way, and how it was
verified. Written to be readable by someone new to the project — each note
explains the concept before the code.

Notes are numbered in the order they were written. Later notes may supersede
earlier ones; where that happens it is stated explicitly.

| Note | Subject |
| --- | --- |
| [0001](0001-phase-0-1-foundation.md) | Phase 0 + 1 — project foundation, PostgreSQL, tenancy and Row Level Security |
| [0002](0002-turborepo-monorepo-restructure.md) | Turborepo monorepo restructure (`backend/` → `apps/backend/`) |
| [0003](0003-phase-2-identity-auth-rbac.md) | Phase 2 — identity, authentication, sessions and RBAC |

## Conventions for future notes

Every note that records a change should answer five questions:

1. **What changed** — the concrete edit, in plain language.
2. **Why** — the problem it solves.
3. **Architectural decision** — the options considered and the reason for the
   one chosen, so the reasoning survives even if the code changes.
4. **Beginner-friendly explanation** — what the underlying concept actually is.
5. **Verification** — the command run and the observed result. "It should work"
   is not verification.

## Source of truth

Product and API behaviour come from two documents, not from these notes:

- `LMAX_PRD.pdf` — product requirements (requirement IDs: `CUS-`, `ACC-`,
  `INV-`, `CTR-`, `PRI-`, `PAY-`).
- `SecondOrigin_Backend.pdf` — backend API, database schema and architecture
  specification (referenced by section, e.g. spec §3.3).

Where those documents leave a decision open, it stays open and is recorded as
such. Open questions are never silently resolved in code.
