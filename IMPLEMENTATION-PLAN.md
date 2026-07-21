
# Implementation Plan

> Phased build plan for the system described in [ARCHITECTURE.md](ARCHITECTURE.md).
> Every sub-phase ends in a **gate**. A gate that has not passed blocks all downstream work.
>
> **Status:** not started · **Last updated:** 2026-07-21

---

## Table of contents

| # | Section |
|---|---|
| — | [How to use this document](#how-to-use-this-document) |
| — | [Phase overview](#phase-overview) |
| — | [Dependency graph](#dependency-graph) |
| 0 | [Foundations](#phase-0--foundations) |
| 1 | [The core loop](#phase-1--the-core-loop) |
| 2 | [Money](#phase-2--money) |
| 3 | [Admin and operations](#phase-3--admin-and-operations) |
| 4 | [Resilience](#phase-4--resilience) |
| 5 | [Hardening](#phase-5--hardening) |
| 6 | [Pilot](#phase-6--pilot) |
| 7 | [V1.1](#phase-7--v11) |
| — | [Gate failure protocol](#gate-failure-protocol) |
| — | [Progress tracker](#progress-tracker) |

---

## How to use this document

### The rule

**No sub-phase begins until the previous gate has passed.** Not "mostly passed", not "passed except one thing we'll come back to". The gate is binary.

This exists because the failure mode of a solo build is not writing bad code — it is writing a lot of code on top of an assumption that was never verified. A gate is the moment you find out.

### What makes a valid gate criterion

Every criterion must be checkable by someone who was not in the room. If two people could disagree about whether it passed, it is not a criterion — it is a hope.

| Type | Marker | Meaning |
|---|---|---|
| **Automated** | `AUTO` | A test or CI check. Runs on every commit thereafter. |
| **Measured** | `MEAS` | A number compared against a threshold. Record the actual value. |
| **Negative proof** | `NEG` | Deliberately break it and confirm the check catches it. |
| **Human trial** | `HUMAN` | A person performs a task unaided. Observed, not self-reported. |
| **Artefact** | `DOC` | A written thing exists — a runbook, a recorded measurement. |

### Negative proof is not optional

Every gate that relies on an automated check must include at least one `NEG` criterion.

> A test suite that has never gone red is not known to work.

If the RLS assertion has never actually failed a build, you do not know it would catch a table shipped without RLS. So you add such a table, watch CI go red, and then remove it. This takes two minutes and is the difference between having a safety net and believing you have one.

### Sizing

`S` ≈ half a day · `M` ≈ 1–2 days · `L` ≈ 3–5 days · `XL` ≈ over a week.

Estimates assume one engineer working with AI assistance, and they are estimates. Track actuals in the [progress tracker](#progress-tracker) — the ratio between estimate and actual after Phase 1 is the only reliable input for predicting Phase 5.

### Why this order

Risk is retired earliest. The three assumptions that could invalidate the whole design are tested in Phases 0, 1 and 2 respectively:

1. **Can RLS plus RPC actually deliver safe multi-tenancy?** If not, everything changes. → Phase 0.
2. **Does the connection economics hold?** If a restaurant needs 26 connections, the pricing fails. → Phase 1.
3. **Is the money path correct under concurrency?** If invoice numbering races, the product is unshippable. → Phase 2.

Features people find exciting — printing, AI menu extraction, multi-outlet — are last, because they are the least likely to kill the project.

---

## Phase overview

| Phase | Name | Sub-phases | Size | Retires the risk of… |
|---|---|---:|---|---|
| **0** | Foundations | 4 | L | Unsafe tenancy; no way to verify anything |
| **1** | The core loop | 6 | XL | The product not working at all |
| **2** | Money | 4 | L | Wrong bills; legally defective invoices |
| **3** | Admin and operations | 5 | L | Nobody can set up a restaurant |
| **4** | Resilience | 5 | L | Failing on bad Wi-Fi — the wedge |
| **5** | Hardening | 5 | M | Being breakable; being unaffordable |
| **6** | Pilot | 3 | M | Building something nobody uses |
| **7** | V1.1 | 5 | L | — post-V1, demand-driven |

**V1 ships at the end of Phase 6.** Phases 0–5 are not shippable increments; they are one product being built in a verifiable order.

---

## Dependency graph

```
  0.1 repo/CI
       │
  0.2 supabase + migrations
       │
  0.3 tenancy skeleton ◀── the security foundation; everything rests here
       │
  0.4 auth + claims
       │
       ├──────────────────────────────┐
       ▼                              ▼
  1.1 menu read              3.1 menu CRUD  (can start in parallel after 0.4)
       │                              │
  1.2 session handshake               │
       │                              │
  1.3 place_order ◀── the highest-risk single function in the system
       │                              │
       ├──────────┐                   │
       ▼          ▼                   │
  1.4 KDS    1.5 customer status      │
       │          │                   │
       └────┬─────┘                   │
            ▼                         │
       1.6 serve                      │
            │                         │
            ▼                         │
       2.1 tax engine                 │
            │                         │
       2.2 bill + invoice no.         │
            │                         │
       2.3 payments                   │
            │                         │
       2.4 close + turnover           │
            │                         │
            └──────────┬──────────────┘
                       ▼
              3.2 tables/QR · 3.3 staff · 3.4 day-end · 3.5 audit
                       │
                       ▼
              4.1 PWA → 4.2 offline KDS → 4.3 outbox → 4.4 liveness → 4.5 degraded
                       │
                       ▼
              5.1 abuse suite · 5.2 rate limits · 5.3 perf · 5.4 backup · 5.5 observability
                       │
                       ▼
              6.1 CSV import → 6.2 pilot prep → 6.3 live pilot
                       │
                       ▼
                   V1 SHIPPED
```

---

## Phase 0 — Foundations

*Goal: make it possible to verify anything. No product features.*

Nothing here is visible to a user, and it is tempting to rush. Don't. Every later gate depends on the harness built here being trustworthy.

---

### 0.1 Repository and toolchain — `S`

**Builds:** pnpm monorepo; three apps (`customer`, `staff`, `admin`) plus `packages/shared`; TypeScript strict mode; ESLint; Prettier; Vitest; GitHub Actions running typecheck → lint → test → build.

**Definition of success**

| | Criterion |
|---|---|
| `AUTO` | A clean clone runs `pnpm install && pnpm verify` green with no manual steps |
| `AUTO` | CI runs on every push and blocks merge on failure |
| `AUTO` | All three apps build and produce a bundle |
| `MEAS` | `tsconfig` has `strict: true`, `noUncheckedIndexedAccess: true` — no `any` escapes in CI |
| `NEG` | Introduce a type error → CI goes red. Introduce a lint error → CI goes red. Revert both |
| `DOC` | `README.md` states how to run each app locally |

---

### 0.2 Supabase projects and migration harness — `M`

**Builds:** three environments on the **free tier** — dev runs locally in Docker (`supabase start`, does not count against the 2-project limit), staging and prod take the two free projects. Supabase CLI wired in; `supabase/migrations/`; pgTAP installed; seed script; schema-diff check in CI.

> **Total infrastructure cost from here through Phase 6 is ~₹100/month** (a domain). No paid plan is needed to build, test or pilot this system — see [ARCHITECTURE.md §23.2](ARCHITECTURE.md#232-cost-per-tenant).

**Definition of success**

| | Criterion |
|---|---|
| `AUTO` | `supabase db reset` rebuilds the entire schema from zero migrations, repeatably |
| `AUTO` | pgTAP runs in CI against a fresh database |
| `AUTO` | Schema diff between staging and prod is empty |
| `AUTO` | Seed script produces the two-tenant fixture from [ARCHITECTURE.md §27.2](ARCHITECTURE.md#272-fixture) |
| `MEAS` | Both remote projects are on the **free** plan; monthly spend is the domain only |
| `DOC` | Staging keepalive is in place, or the un-pause step is written into the release checklist — free projects pause after a week of inactivity |
| `NEG` | Write a deliberately failing pgTAP assertion → CI goes red. Remove it |
| `DOC` | Migration runbook exists: how to write expand/contract, how to roll back, when to deploy ([§22.2](ARCHITECTURE.md#222-environments-and-migrations)) |

---

### 0.3 Tenancy skeleton — `M` ◀ **the critical gate of Phase 0**

**Builds:** `tenants`, `outlets`, `areas`, `tables`, `staff` with the composite-FK pattern; RLS enabled and forced on every table; `auth_tenant_id()` / `auth_outlet_id()` / `auth_role()` helpers; the four structural CI assertions from [§27.3](ARCHITECTURE.md#273-the-isolation-and-abuse-suite).

**Definition of success**

| | Criterion |
|---|---|
| `AUTO` | **S-02** every `public` table has RLS enabled *and* forced |
| `AUTO` | **S-03** every view is `security_invoker` |
| `AUTO` | **S-04** every `SECURITY DEFINER` function pins `search_path` |
| `AUTO` | **S-05** `anon`/`authenticated` hold no write grants on business tables |
| `AUTO` | **X-01** insert with a forged `tenant_id` is rejected |
| `AUTO` | **X-02** a cross-tenant foreign key reference raises a constraint violation |
| `AUTO` | **X-06** staff of outlet A cannot read outlet B of the same tenant |
| `AUTO` | **S-01** tenant A reads zero rows of tenant B's data, on every table |
| `NEG` | Add a table without RLS → **S-02 fails CI**. Add a plain view → **S-03 fails**. Remove both |
| `NEG` | Write a test that *intends* to leak across tenants and confirm it cannot |

> **Do not proceed past this gate on a partial pass.** Every subsequent table inherits these patterns. A tenancy bug found in Phase 5 means auditing every table written since.

---

### 0.4 Auth and claims — `M`

**Builds:** staff email/password login; Custom Access Token Auth Hook injecting `tenant_id`, `outlet_id`, `role` into `app_metadata`; anonymous sign-in path; short access-token TTL with refresh.

**Definition of success**

| | Criterion |
|---|---|
| `AUTO` | A staff JWT carries correct `app_metadata` claims for their tenant, outlet and role |
| `AUTO` | An anonymous JWT carries `is_anonymous: true` |
| `AUTO` | Claims live in `app_metadata`, **not** `user_metadata` |
| `AUTO` | **I-06** a user attempting to write their own `tenant_id` or `role` into `user_metadata` gains no privilege — policies never read it |
| `AUTO` | Deactivating a staff member revokes their refresh token; RPCs re-check `staff.active` live |
| `MEAS` | Access-token TTL is 15 minutes; silent refresh works across a token boundary |
| `NEG` | Hand-craft a JWT with an altered `tenant_id` claim → rejected by signature verification |

---

## Phase 1 — The core loop

*Goal: a customer can scan, order, and the kitchen can cook it. No money yet.*

---

### 1.1 Menu read path — `M`

**Builds:** `menu_categories`, `menu_items`, `menu_variants`, `modifier_groups`, `modifiers`, `menu_item_translations`, `item_availability`; read policies; the customer menu UI.

**Definition of success**

| | Criterion |
|---|---|
| `AUTO` | Menu renders with categories, items, variants and modifier groups |
| `AUTO` | An 86'd item is absent from the customer menu |
| `AUTO` | A scheduled item outside its window is absent |
| `AUTO` | Tenant A cannot read tenant B's menu (**S-01** extended to menu tables) |
| `MEAS` | 40-item menu renders in **< 1.8s FCP** on throttled Slow 4G, mid-tier device profile |
| `MEAS` | Customer bundle **< 100 KB gzipped** — CI fails over budget |
| `NEG` | Push a dependency that breaks the budget → CI goes red. Revert |

---

### 1.2 Session handshake — `M`

**Builds:** `dining_sessions`; 128-bit table tokens; `request_session()` / `approve_session()` / `reject_session()`; the partial unique index; staff floor view; the 4-digit display code.

**Definition of success**

| | Criterion |
|---|---|
| `AUTO` | **Q-05** two simultaneous scans of one table produce **exactly one** session |
| `AUTO` | **Q-03** ordering is impossible while a session is `requested` |
| `AUTO` | **Q-10** a session past `expires_at` rejects all activity |
| `AUTO` | **Q-09** a customer cannot read another session's data |
| `AUTO` | **Q-01** the URL contains no table identifier; token is opaque |
| `AUTO` | A request expires after `pending_approval_ttl_minutes` |
| `MEAS` | **Q-02** tokens are ≥128-bit CSPRNG — assert entropy and non-sequentiality across 1,000 generated tokens |
| `NEG` | Attempt to create a second live session on an occupied table → blocked by the index, not by app code (verify by calling the RPC twice concurrently) |

---

### 1.3 `place_order()` — `L` ◀ **the highest-risk function in the system**

**Builds:** `orders`, `order_items`, `order_item_modifiers`; the full RPC with price resolution, validation, idempotency, rate limiting, partial success, session locking.

**Definition of success**

| | Criterion |
|---|---|
| `AUTO` | **M-01** a price injected into the payload is ignored; the line bills at the menu price |
| `AUTO` | **M-02** `qty = -5` is rejected |
| `AUTO` | **M-03** `qty = 2^31-1` is rejected |
| `AUTO` | **M-11** a variant belonging to another item is rejected |
| `AUTO` | **M-12** a modifier from an unlinked group is rejected |
| `AUTO` | **M-13** an 86'd item is rejected; **the rest of the order still succeeds** |
| `AUTO` | **Q-04** a valid JWT for a closed session is rejected — `session_not_active` |
| `AUTO` | **Q-06** rate limits trip at the configured threshold |
| `AUTO` | Idempotent replay of the same key returns the original order; creates no second order |
| `AUTO` | Same item ×2 in one cart merges to `qty: 2`; same item with a differing note does **not** merge |
| `AUTO` | Required modifier group unsatisfied → rejected, naming the group |
| `NEG` | Remove the `SET search_path` line → **S-04 fails CI**. Restore it |
| `NEG` | Grant `INSERT` on `order_items` to `authenticated` → **S-05 fails CI**. Revoke it |

> Budget more time here than feels reasonable. Every attack in threat class T2 lands on this function.

---

### 1.4 KDS and realtime — `L`

**Builds:** `kitchen_stations`, `kitchen_tickets`, `ticket_items`; station fan-out; broadcast channels with `realtime.messages` authorization; `acknowledge_ticket()` / `advance_ticket()` with optimistic versioning; the KDS UI.

**Definition of success**

| | Criterion |
|---|---|
| `AUTO` | **S-09** subscribing to another tenant's channel is denied |
| `AUTO` | An order spanning three stations produces three tickets |
| `AUTO` | The order is `ready` only when **every** ticket is ready |
| `AUTO` | An item with no station mapping falls back to the default station and never disappears |
| `AUTO` | Two concurrent `advance_ticket` calls: one wins, the loser gets zero rows and refetches — **no error shown to either** |
| `MEAS` | An order appears on the KDS in **< 2s** from placement, p95 |
| `MEAS` | **Connections per restaurant ≤ 6** under a simulated 20-table service — measured in the Supabase dashboard, not assumed |
| `NEG` | Subscribe with a tenant-A token to a tenant-B channel name → denied |

> The connection measurement is the one to take seriously. If it comes in above 6, the unit economics in [§23.2](ARCHITECTURE.md#232-cost-per-tenant) do not hold and the transport decision needs revisiting **before** Phase 2.

---

### 1.5 Customer order status — `S`

**Builds:** polling status view with backoff; acknowledgement-based display; the "taking longer than usual" state.

**Definition of success**

| | Criterion |
|---|---|
| `AUTO` | Status shows "Kitchen confirmed" on **acknowledgement**, not on placement |
| `AUTO` | An unacknowledged order past the threshold shows the "check with staff" message, not a spinner |
| `MEAS` | Poll interval is 5s foreground, 10s backgrounded, stops after 2 minutes idle |
| `MEAS` | The customer surface opens **zero** realtime connections |
| `NEG` | Kill the network mid-poll → UI shows a connection state, then self-heals on return with no reload |

---

### 1.6 Serve and close the loop — `S`

**Builds:** `mark_served()`; waiter view of ready items.

**Definition of success**

| | Criterion |
|---|---|
| `AUTO` | **E2E-1** full happy path green: scan → approve → order → acknowledge → prepare → ready → serve |
| `AUTO` | **E2E-2** three phones on one session all see the same running order |
| `AUTO` | **E2E-3** multi-station order: ready only when all stations are ready |
| `HUMAN` | You place a real order on your own phone against a local build and it reaches a KDS on a second device without you touching anything else |
| `NEG` | Break one link in the chain — reject the session, 86 the item, deny the station — and confirm **E2E-1** goes red rather than passing on a partial path |

> **Phase 1 gate.** At this point the product exists. It cannot take money, but a restaurant could theoretically cook from it.

---

## Phase 2 — Money

*Goal: correct, legally-formed bills under concurrency. The phase where bugs are expensive.*

---

### 2.1 Tax and bill calculation engine — `M`

**Builds:** the calculation logic in SQL (authoritative) plus a TypeScript preview for display; all GST modes; composite-supply branching; rounding.

**One implementation, one preview.** The SQL is authoritative; the TS exists only so the customer can see a running total before the bill is issued. A parity test asserts they agree on every fixture case — two drifting implementations of tax arithmetic is a defect generator.

**Definition of success**

| | Criterion |
|---|---|
| `AUTO` | 5% and 18% modes correct; CGST + SGST sum **exactly** to total tax on every case |
| `AUTO` | Composition mode collects no tax and produces "Bill of Supply" wording |
| `AUTO` | Unregistered mode produces no tax lines |
| `AUTO` | **M-14** a 30-line bill shows no accumulated per-line rounding drift |
| `AUTO` | Round-off is produced and signed correctly in **both** directions |
| `AUTO` | Mixed tax classes on one bill (dine-in food + takeaway packaged good) compute independently |
| `AUTO` | Modifier prices are included in the taxable base |
| `AUTO` | **M-06** discount is capped by role and applied before tax |
| `AUTO` | SQL and TS previews agree on 100% of fixture cases |
| `NEG` | Change one rounding rule → the parity test fails. Revert |

---

### 2.2 Bill generation and invoice numbering — `M`

**Builds:** `bills`, `bill_lines`, `discounts`, `invoice_sequences`; `request_bill()` / `issue_bill()`; the row-locked allocator; business-day and FY derivation.

**Definition of success**

| | Criterion |
|---|---|
| `AUTO` | **100 concurrent `issue_bill` calls produce 100 unique, gapless numbers** |
| `AUTO` | A rolled-back transaction leaves no gap |
| `AUTO` | A bill issued at 00:30 lands in the correct **business day** per `business_day_start` |
| `AUTO` | FY rollover on 1 April restarts the counter at 1 |
| `AUTO` | **M-04** a client-supplied total is ignored |
| `AUTO` | An issued bill is immutable — mutation attempts rejected |
| `AUTO` | Billing is blocked when GSTIN or FSSAI is unconfigured, with a specific message |
| `AUTO` | A rendered invoice contains: legal name, address, GSTIN, **14-digit FSSAI**, invoice number, date, place of supply, per-line taxable value, CGST/SGST split, round-off |
| `NEG` | Replace the row-lock allocator with `MAX()+1` → **the concurrency test fails**. Restore it |

---

### 2.3 Payments and settlement — `S`

**Builds:** `payments`; `record_payment()`; UPI deep-link QR; the cashier settlement UI.

**Definition of success**

| | Criterion |
|---|---|
| `AUTO` | **M-08** a double-tapped payment records once |
| `AUTO` | **M-09** payments exceeding the total are rejected |
| `AUTO` | Multi-mode settlement (cash + UPI) settles correctly |
| `AUTO` | Reversal is a status change; the row is never deleted |
| `AUTO` | **I-09** `DELETE FROM payments` is denied to every role including owner |
| `HUMAN` | The UPI QR scans correctly in a real UPI app and pre-fills the right amount and payee |
| `NEG` | Attempt to settle a bill twice → second attempt rejected |

---

### 2.4 Session close and table turnover — `S`

**Builds:** `close_session()`; table status transitions; the bill race lock.

**Definition of success**

| | Criterion |
|---|---|
| `AUTO` | **M-07** interleaved `place_order` and `issue_bill` under concurrency: the item is either **on the bill or rejected — never free**. Run 100 iterations |
| `AUTO` | **M-10** voiding retains the invoice number and records actor plus reason |
| `AUTO` | A closed session frees the table for a new one |
| `AUTO` | **E2E-4** full money path: order → bill → split → settle → close |
| `NEG` | Remove `FOR UPDATE` from `place_order` → **M-07 fails**. Restore it |

> **Phase 2 gate.** The system can now take a restaurant's money correctly. This is the last gate where a defect is cheap to fix.

---

## Phase 3 — Admin and operations

*Goal: a restaurant can be set up and run by someone who is not you.*

---

### 3.1 Menu management — `M`

**Builds:** menu CRUD; variants; modifier groups; images; one-tap 86'ing with auto-expiry.

**Definition of success**

| | Criterion |
|---|---|
| `AUTO` | Full CRUD across categories, items, variants, modifiers |
| `AUTO` | 86'ing auto-expires at the next `business_day_start` |
| `AUTO` | A price change does **not** alter any existing order |
| `AUTO` | A deleted item still renders correctly on a historical bill |
| `AUTO` | **W-04** SVG upload rejected; **W-05** oversized and wrong-MIME uploads rejected |
| `AUTO` | Uploaded images are re-encoded to WebP under 40 KB |
| `MEAS` | 86'ing an item is **≤ 2 taps** from the KDS |
| `NEG` | Upload a `.png` renamed to `.webp` → rejected by content sniffing, not extension |

---

### 3.2 Tables and QR provisioning — `M`

**Builds:** table CRUD; token generation; QR PDF generation via Edge Function; `rotate_table_token()`; the numeric fallback code.

**Definition of success**

| | Criterion |
|---|---|
| `AUTO` | Creating N tables generates N distinct CSPRNG tokens |
| `AUTO` | **Q-08** the PDF renders the table label in human-readable text beside the QR |
| `AUTO` | Rotation invalidates only the rotated table's token |
| `AUTO` | **Q-07** the fallback code locks out after 5 attempts |
| `AUTO` | Deleting a table with a live session is blocked |
| `AUTO` | Duplicate table labels within an outlet are rejected |
| `HUMAN` | The generated PDF is printed, and the QR scans from a laminated table tent at a realistic angle and lighting |
| `NEG` | Rotate one table's token, then scan the **old** printed code → rejected, while every other table still scans |

---

### 3.3 Staff management — `S`

**Definition of success**

| | Criterion |
|---|---|
| `AUTO` | Role assignment enforced by the permission matrix in [§3.2](ARCHITECTURE.md#32-permission-matrix) |
| `AUTO` | **I-06** deactivation blocks access within the token TTL |
| `AUTO` | **I-07** PIN re-prompt is required for privileged actions on shared terminals |
| `AUTO` | Every role is tested against every RPC — allowed calls succeed, denied calls fail |
| `NEG` | A waiter attempts `issue_bill` → denied. A cashier attempts to edit the menu → denied |

---

### 3.4 Day-end report — `M`

**Definition of success**

| | Criterion |
|---|---|
| `AUTO` | **E2E-10** a scripted service produces a report where **every figure is asserted** |
| `AUTO` | Sales by payment mode sum to total collected |
| `AUTO` | The exceptions block lists every discount, void and post-acknowledgement cancellation **with the staff member's name** |
| `AUTO` | A 1am close falls in one business day, not two |
| `AUTO` | **W-03** CSV export prefixes cells starting `= + - @` |
| `HUMAN` | An owner-type reader understands the report **without explanation** |
| `NEG` | Inject a discount, a void and a post-ack cancellation into the scripted service → each appears in the exceptions block, attributed. Remove one figure from the query → the assertion fails |

---

### 3.5 Audit log — `S`

**Definition of success**

| | Criterion |
|---|---|
| `AUTO` | **I-04** `UPDATE` and `DELETE` on `audit_log` denied to every role including owner |
| `AUTO` | **M-15** price edit → transact → revert leaves both edits recorded with actor and timestamp |
| `AUTO` | Every ⚑ action in the permission matrix writes an audit row |
| `AUTO` | **I-10** a client clock skewed by two hours does not affect any recorded timestamp |
| `NEG` | Attempt to alter an audit row as owner → permission denied |

> **Phase 3 gate — the one that is not automated.**
>
> `HUMAN`: **someone who is not you sets up a restaurant from scratch — menu, tables, staff, first test order — in under 60 minutes, unaided, while you watch silently and take notes.** Do not answer questions. Every question they ask is a defect in the product; write it down.

---

## Phase 4 — Resilience

*Goal: survive bad Wi-Fi. This is the differentiator, not a robustness nicety.*

---

### 4.1 PWA shell — `S`

| | Criterion |
|---|---|
| `AUTO` | Both apps installable; manifest and icons valid |
| `AUTO` | Service worker caches the shell; app opens with no network |
| `MEAS` | Lighthouse PWA checks pass |
| `NEG` | Kill the network, cold-open the staff app → shell loads |

---

### 4.2 Offline KDS — `M`

| | Criterion |
|---|---|
| `AUTO` | Open tickets cached in IndexedDB and rendered with no network |
| `AUTO` | An unmissable "OFFLINE — showing cached orders" banner appears |
| `AUTO` | Socket down > 30s falls back to 10s polling automatically |
| `AUTO` | On reconnect, **all** open tickets are refetched — no reliance on missed messages |
| `MEAS` | KDS runs **14 hours** without reload; memory stays under 100 MB |
| `NEG` | Sever the network for 5 minutes mid-service → the kitchen keeps working from cache |

---

### 4.3 Outbox and replay — `M`

| | Criterion |
|---|---|
| `AUTO` | Staff actions queue to IndexedDB with an idempotency key **generated at queue time** |
| `AUTO` | Replay after reconnect produces exactly one effect per queued action |
| `AUTO` | 4xx business errors surface to the user and are not retried; 5xx back off and retry |
| `AUTO` | Conflicts are reported explicitly — never silently discarded |
| `AUTO` | **E2E-4** offline kitchen: sever network, acknowledge and mark ready, reconnect, verify replay |
| `NEG` | Queue three actions offline, force three delivery attempts each → nine requests, three effects |

---

### 4.4 KDS liveness — `M` ◀ **the silent-failure gate**

**Builds:** Screen Wake Lock; audio alert; Page Visibility handling; `heartbeat()`; escalation state; waiter and admin liveness indicators.

| | Criterion |
|---|---|
| `AUTO` | Escalation fires at `ack_escalation_seconds` and is **a state on the ticket**, surviving refresh and device swap |
| `AUTO` | Escalation clears on acknowledgement |
| `AUTO` | Escalation is reachable only from `queued` |
| `AUTO` | Waiter and admin views show kitchen last-seen within 60s of a heartbeat stopping |
| `AUTO` | **E2E-6** background the KDS tab past the threshold → escalation appears on waiter and admin |
| `MEAS` | Wake Lock holds the screen awake for a 30-minute foreground test on a real Android tablet |
| `HUMAN` | The audio alert is **audible across a noisy room** — tested in an actual kitchen or equivalent noise |
| `NEG` | Put the tablet to sleep mid-service → escalation fires and is visible elsewhere within 90s |

---

### 4.5 Degraded modes — `S`

| | Criterion |
|---|---|
| `AUTO` | Every surface behaves per the [§12.2](ARCHITECTURE.md#122-degraded-mode-per-surface) table with no network |
| `AUTO` | The customer cannot place an order offline — and is told clearly, not shown a spinner |
| `AUTO` | The cashier **cannot** issue an invoice offline |
| `AUTO` | Menu edits are blocked offline |
| `DOC` | A one-page "what to do if it's down" sheet exists for restaurant staff |
| `NEG` | Attempt each forbidden offline action — customer order, cashier invoice, menu edit → each is blocked with a specific message, not a hang or a silent failure |

> **Phase 4 gate — chaos test.** Run a simulated 90-minute dinner service across three devices. At random intervals: kill the network for 30–300s, background the KDS, force-reload the cashier, sleep the kitchen tablet, kill and reopen the customer browser.
>
> **Pass:** zero lost orders, zero duplicated orders, zero incorrect bills, every escalation surfaced, and full reconciliation on reconnect. Record the run in `DOC`.

---

## Phase 5 — Hardening

*Goal: unbreakable by a hostile engineer; affordable at scale.*

---

### 5.1 Complete the abuse suite — `M`

| | Criterion |
|---|---|
| `AUTO` | **All 68 test IDs** from [§25](ARCHITECTURE.md#25-threat-model-and-abuse-catalogue) implemented and passing |
| `AUTO` | The CI registry check passes — no declared threat lacks a test |
| `AUTO` | **W-08** CI greps built assets for the service-role key pattern; zero matches |
| `AUTO` | **W-01** CI greps for `dangerouslySetInnerHTML`; zero matches |
| `AUTO` | **W-02** ESC/POS control bytes stripped from notes before any print stream |
| `NEG` | Delete one abuse test → **the registry check fails CI**. Restore it |
| `NEG` | Plant the service-role key in a client env file → **W-08 fails the build**. Remove it |

---

### 5.2 Rate limiting and cost defence — `S`

| | Criterion |
|---|---|
| `AUTO` | **C-01** scripted anonymous sign-ins are blocked by Turnstile and per-IP limits |
| `AUTO` | Unapproved sessions and their anonymous users are purged hourly |
| `AUTO` | **C-04** statement timeout set; every policy predicate is indexed |
| `AUTO` | **C-05** per-tenant storage quota enforced |
| `MEAS` | Supabase usage alerts configured at **70%** of MAU, connections, egress and storage |
| `NEG` | Script 1,000 anonymous sign-ins → blocked before completion, alert fires |

> C-01 is the cheapest attack against this system and the only one that costs money rather than data. Do not skip it.

---

### 5.3 Performance budget — `S`

| | Criterion |
|---|---|
| `MEAS` | Customer JS **< 100 KB** gzipped; CSS **< 15 KB** — enforced in CI |
| `MEAS` | FCP **< 1.8s**, TTI **< 3.0s** on Slow 4G / mid-tier device |
| `MEAS` | Staff JS **< 250 KB** |
| `MEAS` | p95 `place_order` **< 500ms** |
| `AUTO` | Lighthouse CI runs on every build and fails over budget |
| `HUMAN` | Tested on a **real** low-end Android phone on mobile data, not an emulator |
| `NEG` | Add a 60 KB dependency to the customer app → **CI fails on budget**. Revert |

---

### 5.4 Backup and restore — `S`

**Runs on the free tier.** Free has no automated backups and no PITR, so this sub-phase builds the replacement rather than buying it. See [ARCHITECTURE.md §22.4](ARCHITECTURE.md#224-backup-and-restore).

| | Criterion |
|---|---|
| `AUTO` | **Hourly** `pg_dump` to Cloudflare R2 succeeds and is verified non-empty |
| `AUTO` | A dump is taken automatically before every migration — the migration script refuses to run without one |
| `AUTO` | Retention enforced: 24 hourly, 14 daily, 6 monthly |
| `MEAS` | Recovery point objective is **≤ 1 hour**, demonstrated not assumed |
| `HUMAN` | **A full restore is rehearsed into a scratch project and timed** |
| `DOC` | The restore runbook records the actual elapsed time and every step |
| `DOC` | The Pro upgrade triggers from §22.4 are written down with the current status of each |
| `NEG` | Restore into a scratch project and verify the two-tenant fixture is intact and queryable |
| `NEG` | Delete a table in the scratch project, restore from the R2 dump, confirm full recovery |

> An untested backup is a belief, not a capability. This gate is the moment it becomes a capability — and it costs ₹0.

---

### 5.5 Observability — `S`

| | Criterion |
|---|---|
| `AUTO` | Sentry captures errors from all three apps with release tagging |
| `AUTO` | Alert fires on any money-path RPC failure |
| `AUTO` | Alert fires when a tenant has zero KDS heartbeats during `service_hours` |
| `AUTO` | Uptime pinger alerts after 2 minutes down |
| `DOC` | On-call runbook: what each alert means and the first action for each |
| `NEG` | Trigger each alert deliberately and confirm it arrives where you will actually see it |

> The heartbeat alert is the one that lets you phone a restaurant before they phone you. For a solo operator that is worth more than the rest of the observability stack combined.

---

## Phase 6 — Pilot

*Goal: find out whether any of this survives contact with a real restaurant.*

---

### 6.1 Menu onboarding — `M`

| | Criterion |
|---|---|
| `AUTO` | CSV dry-run reports errors and warnings **without writing anything** |
| `AUTO` | Re-upload is idempotent on `(category, name, variant)` — corrections update, not duplicate |
| `AUTO` | A malformed CSV cannot corrupt a live menu |
| `MEAS` | A 200-item menu imports in **under 15 minutes** including review |
| `HUMAN` | A restaurant owner imports their own real menu with no help from you |
| `NEG` | Upload a CSV with duplicate names, a negative price and a missing category → dry-run reports all three and writes nothing |

---

### 6.2 Pilot preparation — `S`

| | Criterion |
|---|---|
| `DOC` | Staff training sheet — one page, including **the paper fallback** |
| `DOC` | Support contact and published hours agreed with the pilot restaurant |
| `DOC` | Rollback plan: how they revert to their old process within 5 minutes |
| `HUMAN` | Every staff member has placed a test order and completed a test bill |
| `MEAS` | Printed QR codes deployed on every table and scan-tested individually |

---

### 6.3 Live pilot — `L`

**Run for a minimum of 7 consecutive days of real service.**

| | Criterion |
|---|---|
| `MEAS` | **7 consecutive dinner services completed without reverting to paper** |
| `MEAS` | **Zero** lost orders, **zero** duplicate charges, **zero** incorrect bills |
| `MEAS` | Day-end reconciles against the physical cash drawer **every day** |
| `MEAS` | p95 order-to-KDS latency < 2s in production |
| `MEAS` | Realtime connections per restaurant ≤ 6, measured live |
| `MEAS` | Escalation rate trends down as staff learn the system |
| `HUMAN` | **The owner asks to keep using it** — the only criterion that genuinely matters |
| `DOC` | Every question staff asked, logged. Each is a product defect to triage |

> **V1 ships when this gate passes.** If the owner does not want to continue, that is not a failed gate — it is the most valuable information in the project, and it arrived before you built Phase 7.

---

## Phase 7 — V1.1

Demand-driven. **Each item stays unbuilt until its trigger fires.** Triggers are from [ARCHITECTURE.md §28](ARCHITECTURE.md#28-roadmap).

| Sub-phase | Trigger | Gate summary |
|---|---|---|
| 7.1 LAN thermal printing | A restaurant that will not adopt a screen | Bridge claims jobs atomically; **W-02** control bytes stripped; printer failure visible; KDS unaffected when the printer dies |
| 7.2 AI menu extraction | Onboarding time is measurably losing deals | Human review before any write; extraction never writes live; accuracy measured on 5 real menus |
| 7.3 Table merge/move/split | Observed on the floor | Merge blocked post-issue; moved tickets re-render the new label; split assigns every item to exactly one bill |
| 7.4 Localization | A customer asks | Fallback to base locale never blocks; KOT falls back when the codepage cannot encode |
| 7.5 Item sales / hourly reports | Owners ask "what sells?" | Figures reconcile with the day-end report |

---

## Gate failure protocol

A failed gate is the system working as designed. What matters is what happens next.

```
   Gate fails
        │
        ▼
   Is the criterion wrong, or is the code wrong?
        │
        ├── Code wrong ──────▶ fix it. Re-run the whole gate, not just
        │                      the failed criterion.
        │
        └── Criterion wrong ─▶ STOP. Do not edit the criterion to pass.
                               Write down why it was wrong.
                               Get the reasoning checked.
                               Then amend it, and note the amendment
                               in the progress tracker.
```

**The one rule that protects the whole scheme: never weaken a criterion to make a gate pass.** The temptation arrives at 11pm when one assertion out of forty is red and everything else works. That is precisely the assertion worth respecting — the other thirty-nine were never going to find anything.

**Waivers.** A gate may be passed with a documented waiver only if all three hold:

1. The failing criterion is not in threat classes T1, T2, T3 or T5 — **security and money are never waived**.
2. The waiver has an expiry date and a named follow-up sub-phase.
3. It is recorded in the progress tracker with its reasoning.

**Discovering a missing criterion mid-phase** means the gate was incomplete. Add it, re-run the gate, and add the same class of criterion to every later gate it applies to.

---

## Progress tracker

Update as you go. `Actual` vs `Est` after Phase 1 is your only real velocity signal.

| Sub-phase | Est | Actual | Gate | Date | Notes / waivers |
|---|---|---|---|---|---|
| 0.1 Repo and toolchain | S | ~3h | **☑ PASSED** | 2026-07-21 | 6 of 6. Merge-blocking proven by PR #1 |
| 0.2 Supabase and migrations | M | | ☐ | | |
| 0.3 Tenancy skeleton | M | | ☐ | | ← critical |
| 0.4 Auth and claims | M | | ☐ | | |
| 1.1 Menu read path | M | | ☐ | | |
| 1.2 Session handshake | M | | ☐ | | |
| 1.3 `place_order()` | L | | ☐ | | ← highest risk |
| 1.4 KDS and realtime | L | | ☐ | | ← measure connections |
| 1.5 Customer status | S | | ☐ | | |
| 1.6 Serve | S | | ☐ | | |
| 2.1 Tax engine | M | | ☐ | | |
| 2.2 Bill and invoice numbering | M | | ☐ | | |
| 2.3 Payments | S | | ☐ | | |
| 2.4 Close and turnover | S | | ☐ | | |
| 3.1 Menu management | M | | ☐ | | |
| 3.2 Tables and QR | M | | ☐ | | |
| 3.3 Staff management | S | | ☐ | | |
| 3.4 Day-end report | M | | ☐ | | |
| 3.5 Audit log | S | | ☐ | | ← human trial |
| 4.1 PWA shell | S | | ☐ | | |
| 4.2 Offline KDS | M | | ☐ | | |
| 4.3 Outbox and replay | M | | ☐ | | |
| 4.4 KDS liveness | M | | ☐ | | ← silent failure |
| 4.5 Degraded modes | S | | ☐ | | ← chaos test |
| 5.1 Abuse suite | M | | ☐ | | |
| 5.2 Rate limiting | S | | ☐ | | |
| 5.3 Performance budget | S | | ☐ | | |
| 5.4 Backup and restore | S | | ☐ | | |
| 5.5 Observability | S | | ☐ | | |
| 6.1 Menu onboarding | M | | ☐ | | |
| 6.2 Pilot preparation | S | | ☐ | | |
| 6.3 Live pilot | L | | ☐ | | ← V1 ships |

---

## Gate log

Evidence for each gate decision. Written at the time, not reconstructed later.

### 0.1 Repository and toolchain — ☑ **PASSED**

Commits `5256897`, `8a243bd` · [CI run](https://github.com/abhishekSonawane97/Resto-lifecycle/actions/runs/29840588761) · PR #1 (merge-block proof) · 2026-07-21

| | Criterion | Result |
|---|---|---|
| `AUTO` | Clean clone runs install + verify green, no manual steps | **PASS** — CI does exactly this from a fresh checkout; both jobs green |
| `AUTO` | CI runs on every push | **PASS** — workflow triggered on push to `main`, all 5 steps green |
| `AUTO` | CI **blocks merge** on failure | **PASS** — PR #1, see evidence below |
| `AUTO` | All three apps build | **PASS** — customer/staff/admin, 61.2 KB gzipped each |
| `MEAS` | `strict: true`, `noUncheckedIndexedAccess: true` | **PASS** — plus `exactOptionalPropertyTypes`, `noImplicitReturns`, `noUnusedLocals` |
| `NEG` | Type error → red; lint error → red; revert | **PASS** — 6 of 6 locally, plus PR #1 proving it at CI level |
| `DOC` | README states how to run each app | **PASS** |

**Negative proofs executed** (all reverted, clean tree re-verified after):

| Proof | Expected | Result |
|---|---|---|
| Type error in `money.ts` | typecheck exit 2 | ✓ |
| Unused variable in `index.ts` | lint exit 1 | ✓ |
| `dangerouslySetInnerHTML` in a component | lint exit 1 | ✓ |
| Deliberately failing test | vitest exit 1 | ✓ |
| Planted `service_role` JWT in a built bundle | scan exit 1 | ✓ |
| Clean tree afterwards | verify exit 0 | ✓ |

**Merge-blocking proof (PR #1).** A branch carrying a deliberate type error and
a lint violation was pushed and opened as a pull request against `main`:

| Signal | Result |
|---|---|
| `GET /rules/branches/main` — what GitHub actually enforces | Both checks listed as **required** |
| PR #1 check results | `verify` **failed** in 22s, tagged *Required*; secrets scan passed |
| Merge button | **Disabled** |
| Direct `git push origin main` | Rejected: *"Changes must be made through a pull request"* |

Ruleset `main protection` (id 19423522, enforcement `active`, target
`~DEFAULT_BRANCH`): required status checks with
`strict_required_status_checks_policy: true`, pull request required with 0
approvals, plus `deletion` and `non_fast_forward` restrictions.

> **Recorded because it cost time:** the REST field `pull.mergeable_state`
> returned `unstable`, not `blocked`, throughout — and an early assertion script
> wrongly reported the gate as failing on that basis. `mergeable_state` predates
> repository rulesets and is not ruleset-aware. **Use
> `GET /rules/branches/{branch}` to verify enforcement, not `mergeable_state`.**
> A second harness bug also mattered: piping `git push` into `tail` made an `if`
> read *tail's* exit status, masking a correctly-rejected push as a success.
> Both were faults in the measuring instrument, not the thing measured — which
> is exactly why a `NEG` proof exists.

**Workflow change from here.** `main` is protected, so every subsequent change —
including documentation — goes through a branch and a pull request. Direct
pushes to `main` no longer work for anyone.

Gate passed. Sub-phase 0.2 may begin.

---

*Companion to [ARCHITECTURE.md](ARCHITECTURE.md).*
