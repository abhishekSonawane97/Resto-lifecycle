# Resto — QR ordering for small restaurants

A multi-tenant, QR-based dine-in ordering and billing system, built for small
independent restaurants in India.

- **[ARCHITECTURE.md](ARCHITECTURE.md)** — the design. Data model, trust
  boundaries, threat model, edge cases, test plan.
- **[IMPLEMENTATION-PLAN.md](IMPLEMENTATION-PLAN.md)** — phased build plan.
  Every sub-phase ends in a gate that must pass before the next begins.

## Status

**Phase 0.1 — repository and toolchain.** No product features yet.

## Requirements

| | Version | Notes |
|---|---|---|
| Node | ≥ 20.19 | |
| pnpm | 9.15.9 | `corepack enable` |
| Docker | any recent | needed from 0.2 for local Supabase |

## Getting started

```bash
pnpm install     # also installs the pre-push hook
pnpm verify      # typecheck · lint · format · test · build
```

`pnpm verify` is exactly what CI runs. If it is green locally, CI should be green.

## Running an app

```bash
pnpm dev:customer   # http://localhost:5173  — the QR ordering surface
pnpm dev:staff      # http://localhost:5174  — KDS, waiter, cashier
pnpm dev:admin      # http://localhost:5175  — menu, tables, staff, reports
```

Three separate bundles, deliberately: a customer's phone never downloads the
admin app, and the KDS can be cached independently
([ARCHITECTURE.md §23.1](ARCHITECTURE.md#231-topology)).

## Layout

```
apps/
  customer/     QR ordering — strict <100 KB JS budget (§24.2)
  staff/        KDS · waiter · cashier — installable PWA, offline-capable
  admin/        menu · tables · staff · reports
packages/
  shared/       money primitives, shared types
scripts/
  check-bundle-secrets.mjs   fails the build on a leaked key (§25 T7.8)
  install-hooks.mjs          pre-push hook
  scaffold-apps.mjs          one-shot app shell generator
```

## Commands

| Command | Does |
|---|---|
| `pnpm verify` | The full gate — run before pushing |
| `pnpm typecheck` | `tsc --build` across all projects |
| `pnpm lint` | ESLint, type-aware |
| `pnpm format` | Prettier, write |
| `pnpm test` | Vitest, once |
| `pnpm test:watch` | Vitest, watch |
| `pnpm build` | Build all three apps |

## Conventions

**Money is integer paise. Never float, never rupees.** `₹450.50` is `45050`.
Use the helpers in `@resto/shared` — see
[ARCHITECTURE.md §4.3](ARCHITECTURE.md#43-invariants-encoded-in-the-schema)
and [§15.4](ARCHITECTURE.md#154-rounding).

**TypeScript runs strict**, including `noUncheckedIndexedAccess` and
`exactOptionalPropertyTypes`. Not negotiable — gate 0.1.

**`dangerouslySetInnerHTML` is banned** by lint rule. Customer order notes reach
the kitchen display and the printer ([§25 T7.1](ARCHITECTURE.md#t7--web-layer)).

**Secrets never enter a client bundle.** `scripts/check-bundle-secrets.mjs` runs
in CI and fails the build. The `service_role` key bypasses RLS entirely.

## Development discipline

From [IMPLEMENTATION-PLAN.md](IMPLEMENTATION-PLAN.md):

> No sub-phase begins until the previous gate has passed. Not "mostly passed",
> not "passed except one thing we'll come back to". The gate is binary.

And: never weaken a criterion to make a gate pass.
