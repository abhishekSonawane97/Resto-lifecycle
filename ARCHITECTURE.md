# Restaurant QR Ordering — Architecture

> Design document for a multi-tenant, QR-based dine-in ordering and billing system for small restaurants in India.
>
> **Status:** design, pre-implementation · **Last updated:** 2026-07-21

---

## Table of contents

| # | Section |
|---|---|
| 1 | [Context, scope and non-goals](#1-context-scope-and-non-goals) |
| 2 | [Product principles](#2-product-principles) |
| 3 | [Actors and permissions](#3-actors-and-permissions) |
| 4 | [Domain model](#4-domain-model) |
| 5 | [Menu model](#5-menu-model) |
| 6 | [State machines](#6-state-machines) |
| 7 | [Trust boundaries and the RPC surface](#7-trust-boundaries-and-the-rpc-surface) |
| 8 | [QR and session trust model](#8-qr-and-session-trust-model) |
| 9 | [Multi-tenancy and RLS](#9-multi-tenancy-and-rls) |
| 10 | [Realtime design](#10-realtime-design) |
| 11 | [Order acknowledgement and KDS liveness](#11-order-acknowledgement-and-kds-liveness) |
| 12 | [Offline, failure and degraded modes](#12-offline-failure-and-degraded-modes) |
| 13 | [Ordering rules and concurrency](#13-ordering-rules-and-concurrency) |
| 14 | [Table operations and split bills](#14-table-operations-and-split-bills) |
| 15 | [Billing and tax engine](#15-billing-and-tax-engine) |
| 16 | [Payments](#16-payments) |
| 17 | [Printing](#17-printing) |
| 18 | [Reporting and day-end](#18-reporting-and-day-end) |
| 19 | [Menu onboarding](#19-menu-onboarding) |
| 20 | [Tenant configuration registry](#20-tenant-configuration-registry) |
| 21 | [Platform layer](#21-platform-layer) |
| 22 | [Operations for a solo maintainer](#22-operations-for-a-solo-maintainer) |
| 23 | [Deployment and cost model](#23-deployment-and-cost-model) |
| 24 | [Device and performance budget](#24-device-and-performance-budget) |
| 25 | [Threat model and abuse catalogue](#25-threat-model-and-abuse-catalogue) |
| 26 | [Edge-case catalogue](#26-edge-case-catalogue) |
| 27 | [Test plan](#27-test-plan) |
| 28 | [Roadmap](#28-roadmap) |
| 29 | [Architecture decision records](#29-architecture-decision-records) |

---

## 1. Context, scope and non-goals

### 1.1 The problem

A customer sits at a table. To order, they must catch a waiter's eye, wait, recite an order, hope it was heard correctly, and repeat the ritual for every additional item. To pay, they wait again. The restaurant, meanwhile, hand-writes orders onto paper slips that get lost, misread, or forgotten, and assembles the bill by hand at the end.

The system removes friction from **both** sides of that interaction:

- The customer scans a QR at the table, browses, orders, adds more later, and asks for the bill — without flagging anyone down.
- The restaurant gets orders directly onto a kitchen screen, and a bill that assembles itself.

Nothing more. The value is in making dine-in ordering effortless, not in becoming a restaurant ERP.

### 1.2 Who this is for

Small, independent restaurants, cafés and dhabas — roughly 10 to 40 tables, one outlet, often in tier-2 and tier-3 Indian cities. Owner-operated. Thin margins. Frequently no existing digital system beyond a calculator and a receipt book.

### 1.3 Who is building it

**One engineer.** Not a company. This constraint is not incidental — it is the strongest force acting on this architecture, and it is why several conventional "best practices" are deliberately rejected below.

It means:

- There is no ops team. Anything requiring 24/7 attention is disqualified.
- There is no support rota. The system must fail visibly and locally rather than silently and centrally.
- There is no runway to burn. Fixed infrastructure cost must stay near zero until revenue exists.
- Every subsystem added is one more thing that can page a single human at 9pm on a Saturday.

We are not competing with Petpooja, DotPe, Toast or Restroworks on features. We cannot and should not try. We compete by being cheap, reliable, and genuinely simple for a restaurant that has never used software before.

### 1.4 In scope for V1

- QR-based customer ordering with a staff-approved table session
- Staff-entered orders (table, counter, parcel) — so the restaurant needs no second system
- Kitchen display with acknowledgement and multi-station routing
- Bill generation with GST, and settlement recorded by a cashier
- Menu management, table management, staff management
- Day-end reconciliation report
- Multi-tenant from the first line of schema

### 1.5 Explicitly NOT in V1

Deferred deliberately. Each solves a different problem than the one we are solving, and each carries ongoing cost.

| Not building | Why not |
|---|---|
| Loyalty points | Different problem — retention, not ordering friction |
| Customer accounts / login | The whole point is that no login is needed |
| WhatsApp / SMS marketing | We deliberately do not build a spam channel — see §2 |
| Email invoices | Does not reduce anyone's work |
| Coupons and promotions | Merchandising, not ordering |
| Reviews and ratings | A different product |
| Analytics dashboards | Day-end report covers the real need; dashboards are decoration |
| Inventory and recipe costing | Mature solutions exist; enormous surface area |
| Table reservations | Pre-arrival problem, not in-restaurant |
| Swiggy / Zomato integration | Delivery is a different workflow with different economics |
| Payroll, accounting, CRM | Not our business |
| Payment gateway | See ADR-004 — the restaurant's own UPI QR is free and simpler |
| e-Invoice / IRP integration | Our customers are far below the ₹5 crore threshold — see §15.7 |

**Rule for adding anything to this list's opposite:** it must remove a daily, repeated action from a real user. "It would be nice" is not a reason. "It is technically interesting" is a warning sign.

### 1.6 Out of scope for this document

Business strategy, competitor analysis, pricing negotiation, and go-to-market. This document is about how the software works.

---

## 2. Product principles

These resolve arguments. When a design question comes up, the answer usually falls out of one of these.

**P1 — The restaurant must be able to run its evening even when we are broken.**
Every surface defines what it can still do with no network. A system that stops the kitchen when the Wi-Fi hiccups is worse than paper. Research into why Indian restaurants abandon POS software puts internet outages and slow in-service support at the top of the list. Offline tolerance is not a feature; it is the wedge.

**P2 — Never trust the client.**
The browser can edit URLs, modify JavaScript, and send arbitrary API calls. Our anon key ships in the bundle. Every request is hostile until the server proves otherwise, using state the server owns.

**P3 — We do not collect what we do not need.**
No customer phone number, no email, no account, no tracking. The customer eats and leaves. This is a product stance first — being spammed after a meal is genuinely unpleasant — and it happens to eliminate an entire class of DPDP Act obligation.

**P4 — Money is computed on the server, always.**
Prices, taxes, discounts and totals are derived in the database from the database. The client never asserts an amount.

**P5 — History is immutable.**
A price change today does not alter yesterday's bill. A deleted menu item still appears on the bill that sold it. Nothing that touched money is ever hard-deleted.

**P6 — Configuration, not code.**
Two restaurants differ in data, never in deployed code. `const GST = 5` is a bug. See §20.

**P7 — Silence is a failure mode.**
An order that nobody has seen is not "delivered". The system must notice absence — an unacknowledged ticket, a kitchen screen that has stopped reporting in — and escalate it to a human.

**P8 — Complexity must be earned.**
No Redis, no queues, no microservices, no Kubernetes until a specific, encountered problem demands it. Every component is a component someone has to keep alive.

---

## 3. Actors and permissions

### 3.1 Actors

| Actor | Authenticates as | Typical device |
|---|---|---|
| **Customer** | Anonymous JWT bound to a dining session | Own phone, browser |
| **Waiter** | Staff account + PIN | Shared phone or tablet |
| **Kitchen** | Staff account (station-scoped) | Wall tablet or old laptop |
| **Cashier** | Staff account + PIN | Counter tablet or desktop |
| **Admin** (manager) | Staff account, password | Phone or desktop |
| **Owner** | Staff account, password | Phone |
| **Platform operator** (us) | Separate console, service role | Laptop |

### 3.2 Permission matrix

`✓` allowed · `—` denied · `⚑` allowed but audited and capped by configuration

| Capability | Customer | Waiter | Kitchen | Cashier | Admin | Owner |
|---|:--:|:--:|:--:|:--:|:--:|:--:|
| Scan QR, view menu | ✓ | ✓ | — | ✓ | ✓ | ✓ |
| Request a session | ✓ | — | — | — | — | — |
| Approve / reject a session | — | ✓ | — | ✓ | ✓ | ✓ |
| Place order (own session) | ✓ | — | — | — | — | — |
| Place order for any table | — | ✓ | — | ✓ | ✓ | ✓ |
| Add special instructions | ✓ | ✓ | — | ✓ | ✓ | ✓ |
| Cancel own item (pre-acknowledge) | ✓ | ✓ | — | ✓ | ✓ | ✓ |
| Cancel item after acknowledge | — | ⚑ | — | ⚑ | ⚑ | ⚑ |
| View own session's orders | ✓ | ✓ | — | ✓ | ✓ | ✓ |
| View another table's orders | — | ✓ | — | ✓ | ✓ | ✓ |
| Acknowledge ticket | — | — | ✓ | — | ✓ | ✓ |
| Mark preparing / ready | — | — | ✓ | — | ✓ | ✓ |
| Mark item unavailable (86) | — | ✓ | ✓ | ✓ | ✓ | ✓ |
| Mark served | — | ✓ | — | ✓ | ✓ | ✓ |
| Merge / move / split table | — | ✓ | — | ✓ | ✓ | ✓ |
| Request bill | ✓ | ✓ | — | ✓ | ✓ | ✓ |
| Generate bill / invoice | — | — | — | ✓ | ✓ | ✓ |
| Apply discount | — | — | — | ⚑ | ⚑ | ⚑ |
| Record payment | — | — | — | ✓ | ✓ | ✓ |
| Close session | — | ✓ | — | ✓ | ✓ | ✓ |
| Void a bill | — | — | — | — | ⚑ | ⚑ |
| Edit menu / prices | — | — | — | — | ✓ | ✓ |
| Manage tables | — | — | — | — | ✓ | ✓ |
| Manage staff | — | — | — | — | ⚑ | ✓ |
| View day-end report | — | — | — | ✓ | ✓ | ✓ |
| View audit log | — | — | — | — | ✓ | ✓ |
| Delete payment history | — | — | — | — | — | — |
| Change outlet tax / legal config | — | — | — | — | — | ✓ |

Note the last two rows. **Nobody can delete payment history** — not even the owner. And tax/GSTIN/FSSAI configuration is owner-only, because getting it wrong produces legally defective invoices.

### 3.3 Customer "cannot" list

Stated explicitly because these are the security-relevant negatives:

- Cannot change prices, or influence any amount
- Cannot change which table they are ordering to
- Cannot edit or cancel an order once the kitchen has acknowledged it
- Cannot see any other table's orders, bills, or session
- Cannot order without an approved, live session
- Cannot order after the bill has been requested
- Cannot reach any staff or admin surface

---

## 4. Domain model

### 4.1 Hierarchy

```
tenant  (the business — "Sharma Restaurant")
  └── outlet  (a physical location; V1 ships one, schema supports many)
        ├── area        ("Ground floor", "Terrace", "AC hall")
        │     └── table
        │           └── dining_session   (one party, one visit)
        │                 └── order
        │                       └── order_item
        │                             └── order_item_modifier
        ├── kitchen_station  ("Main", "Tandoor", "Bar", "Dessert")
        ├── menu_category → menu_item → variant / modifier_group
        └── staff
```

**Why `outlet` exists in V1 even though every tenant has one.** Adding it later means migrating every table, every foreign key, and every RLS policy in a live shared-schema database. Cost today: one column and one join. Cost later: a weekend of high-risk migration. See ADR-008.

**Why `dining_session` exists.** The original sketch had orders belonging directly to a table. A table hosts many parties in one evening; if orders hang off the table, then billing, splitting, table turnover, and every per-visit metric are wrong. The **session is the unit of billing** — one party, one visit, one bill (or several, if split).

### 4.2 Entity-relationship sketch

```
┌──────────┐      ┌──────────┐      ┌──────────┐      ┌──────────┐
│ tenants  │─1:N─▶│ outlets  │─1:N─▶│  areas   │─1:N─▶│  tables  │
└──────────┘      └──────────┘      └──────────┘      └────┬─────┘
                       │                                   │ 1:N
                       │ 1:N                               ▼
                       ▼                          ┌──────────────────┐
                  ┌─────────┐                     │ dining_sessions  │
                  │  staff  │◀──approved_by───────│  status, TTL     │
                  └─────────┘                     └────────┬─────────┘
                       │                                   │ 1:N
                       │                                   ▼
                       │                            ┌────────────┐
                       │                   ┌────────│   orders   │
                       │                   │        └─────┬──────┘
                       │            placed_by              │ 1:N
                       │                                   ▼
                       │                          ┌─────────────────┐
                       │                          │   order_items   │  ◀── price snapshot
                       │                          └────┬───────┬────┘
                       │                               │       │ 1:N
                       │                               │       ▼
                       │                               │  ┌──────────────────────┐
                       │                               │  │ order_item_modifiers │
                       │                               │  └──────────────────────┘
                       │                               │
                       │                        N:1    │    N:M
                       │                               ▼
        ┌──────────────┴───┐   ┌────────────┐   ┌──────────────┐
        │ kitchen_stations │◀──│  tickets   │──▶│ ticket_items │
        └──────────────────┘   └────────────┘   └──────────────┘

┌──────────────────┐      ┌──────────┐      ┌────────────┐
│ dining_sessions  │─1:N─▶│  bills   │─1:N─▶│  payments  │
└──────────────────┘      └────┬─────┘      └────────────┘
                               │ 1:N
                               ├──────────▶ bill_lines  (which order_items are on this bill)
                               └──────────▶ discounts   (who authorised, why)

┌────────────────────┐   ┌───────────┐   ┌────────────────────┐
│ invoice_sequences  │   │ audit_log │   │ device_heartbeats  │
│ (tenant,outlet,FY) │   │ append-   │   │ (KDS liveness)     │
│  row-locked        │   │  only     │   └────────────────────┘
└────────────────────┘   └───────────┘

Menu side:
┌─────────────────┐    ┌────────────┐    ┌──────────────────┐
│ menu_categories │─N─▶│ menu_items │─N─▶│  menu_variants   │ (Half / Full)
└─────────────────┘    └─────┬──────┘    └──────────────────┘
                             │ N:M
                             ▼
                    ┌─────────────────┐    ┌───────────┐
                    │ modifier_groups │─N─▶│ modifiers │ (Extra cheese +₹40)
                    └─────────────────┘    └───────────┘
                             │
                             ├──▶ menu_item_translations  (hi, mr)
                             ├──▶ item_availability       (86'ing)
                             └──▶ menu_item_station       (routing)
```

### 4.3 Invariants encoded in the schema

These are enforced by the database, not by application discipline.

**Every tenant-owned table carries `tenant_id NOT NULL`.** No exceptions. This is what RLS keys on.

**Composite foreign keys include `tenant_id`.** Every parent has `UNIQUE (tenant_id, id)`, and children reference `(tenant_id, parent_id)`:

```sql
CREATE TABLE menu_items (
  tenant_id    uuid NOT NULL,
  id           uuid NOT NULL DEFAULT gen_random_uuid(),
  outlet_id    uuid NOT NULL,
  category_id  uuid NOT NULL,
  ...
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, outlet_id)   REFERENCES outlets       (tenant_id, id),
  FOREIGN KEY (tenant_id, category_id) REFERENCES menu_categories(tenant_id, id)
);
```

This makes a cross-tenant reference **unrepresentable** rather than merely forbidden. An `order_item` cannot point at another tenant's `menu_item` even if RLS is misconfigured, even if a `SECURITY DEFINER` function has a bug, even if someone runs raw SQL as the table owner. It is the cheapest structural defence we have, and it costs one extra column in each FK.

**Money is `bigint` paise.** Never `float`, never `numeric` in application paths, never rupees. `₹450.50` is `45050`. Floating-point rupees produce bills that are off by a paisa, which erodes trust faster than an outage. All arithmetic is integer; the only division is in tax computation, which rounds explicitly (§15.4).

**Quantities are constrained.** `CHECK (qty BETWEEN 1 AND 99)`. This is not politeness — it blocks negative-quantity total manipulation and integer-overflow attacks (§25, T2).

**Mutable business rows carry `version integer NOT NULL DEFAULT 0`** for optimistic concurrency (§13.3).

**Nothing that touched money is deletable.** `orders`, `order_items`, `bills`, `payments` and `audit_log` have no `DELETE` grant to any application role. Removal is expressed as a status transition (`cancelled`, `voided`) carrying an actor and a reason.

### 4.4 Core table sketches

Abbreviated — full DDL lives in migrations. Shown here for the fields that carry design meaning.

```sql
-- A party's visit. The unit of billing.
dining_sessions (
  tenant_id, id, outlet_id, table_id,
  status,               -- see §6.2
  short_code,           -- 4-digit human-readable, shown to staff on approval
  guest_count,
  opened_at,            -- QR scanned
  approved_at, approved_by,
  bill_requested_at,
  closed_at, closed_by,
  expires_at,           -- hard TTL; see §8.4
  merged_into_id,       -- set when this session was merged away (§14.1)
  version
)

-- Placement-time snapshot. This is what makes rules 5 and 6 structural.
order_items (
  tenant_id, id, order_id,
  menu_item_id, variant_id,
  name_snapshot        text    NOT NULL,   -- "Paneer Tikka (Half)"
  unit_price_paise     bigint  NOT NULL,   -- resolved server-side at placement
  qty                  int     NOT NULL CHECK (qty BETWEEN 1 AND 99),
  tax_rate_bp          int     NOT NULL,   -- basis points: 500 = 5%
  tax_class_snapshot   text    NOT NULL,   -- 'restaurant_service' | 'packaged_good'
  hsn_snapshot         text,
  note                 text,               -- customer instruction, sanitised (§17.3)
  status,                                  -- see §6.4
  cancelled_reason, cancelled_by,
  version
)

-- Gapless, per tenant, per outlet, per financial year.
invoice_sequences (
  tenant_id, outlet_id,
  fy            text,      -- '2026-27'
  series        text,      -- 'INV'
  last_number   bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, outlet_id, fy, series)
)

-- Append-only. No UPDATE grant, no DELETE grant, to anyone.
audit_log (
  tenant_id, id, outlet_id,
  actor_staff_id, actor_role, actor_ip,
  action,        -- 'price.changed', 'bill.discount.applied', 'order.item.cancelled'
  entity, entity_id,
  before jsonb, after jsonb,
  reason text,
  at timestamptz NOT NULL DEFAULT now()
)
```

**Why `tax_rate_bp` is stored as an integer in basis points.** Storing `5.0` as a float and multiplying invites drift. `500` basis points multiplied into integer paise and divided once, with an explicit rounding rule, is exact and reproducible — which matters when a bill is reprinted six months later during a tax audit.

**Why `name_snapshot` and not a join.** Transcript rule 6: a deleted menu item must still appear correctly on the bill that sold it. Rule 5: changing a price must never alter an existing order. Both are satisfied automatically if the order line carries its own copy. A join to `menu_items` would silently rewrite history. This is the single most important modelling decision in the document after `dining_session`.

---

## 5. Menu model

A menu is not `name + price`. Getting this wrong means a rewrite, because every order line, every ticket and every bill references it. It is modelled properly on day one even though V1's UI will only expose part of it.

### 5.1 What real Indian small-restaurant menus contain

| Reality | Modelled as |
|---|---|
| "Paneer Butter Masala — Half ₹180 / Full ₹320" | `menu_variants` |
| "Extra cheese +₹40, no onion, Jain" | `modifier_groups` → `modifiers` |
| "Thali (2 sabzi + 4 roti + rice + dal)" | combo item; components are descriptive, priced as one line |
| "Breakfast served 7–11am only" | availability window on category or item |
| "Paneer over — remove it for today" | `item_availability` (86'ing) with auto re-enable |
| "पनीर टिक्का" on a Marathi menu | `menu_item_translations` |
| Sealed water bottle vs a served cold drink | `tax_class` + `is_packaged_good` — see §15.3 |
| Drinks go to the bar, dessert to the sweets counter | `menu_item_station` |

### 5.2 Variants

A variant is a *purchasable form* of an item, not a modifier. Half and Full are different price points of the same dish, and exactly one must be chosen.

```
menu_items                    menu_variants
────────────                  ───────────────────────────────
Paneer Tikka        ──1:N──▶  Half   ₹180   sort 1  active
  base_price NULL             Full   ₹320   sort 2  active
```

Rules:

- If an item has variants, `base_price` is `NULL` and a variant **must** be selected. The RPC rejects an order line for a variant-bearing item with no `variant_id`.
- If an item has no variants, `base_price` is `NOT NULL` and `variant_id` must be `NULL`.
- Enforced by a `CHECK` constraint plus validation in `place_order()`, because the client cannot be trusted to send a coherent pair.
- Variant price is **absolute**, not a delta. Deltas seem elegant and then someone sets Full = base + ₹140 and later changes base, silently repricing Full. Absolute prices are boring and correct.

### 5.3 Modifier groups

A modifier group attaches to many items and defines selection rules:

```
modifier_groups
  name           "Choice of bread"
  min_select     1
  max_select     1
  required       true
      │
      └── modifiers
            Roti        ₹0
            Butter Roti ₹15
            Naan        ₹40
```

`min_select` / `max_select` are validated server-side in `place_order()`. A group with `min_select = 0, max_select = N` is a free-form add-on list ("Extra cheese", "Extra spicy"). Modifier prices are added to the line and snapshotted into `order_item_modifiers` exactly like the item price.

### 5.4 Availability, and 86'ing

Three distinct concepts that are often conflated:

| Concept | Field | Meaning | Who sets it |
|---|---|---|---|
| **Active** | `menu_items.active` | On the menu at all | Admin |
| **Scheduled** | `available_from` / `available_to` / `days_mask` | Breakfast-only, weekends-only | Admin |
| **86'd** | `item_availability` | Ran out *today* | Any staff, from any surface |

86'ing needs to be one tap from the kitchen and needs to **auto-expire**. The row carries `until timestamptz`; the default is end of the current business day (§18.2), so nobody has to remember to re-enable paneer tomorrow morning. Forgetting to re-enable is the failure mode that makes staff stop using the feature.

An 86'd item disappears from the customer menu immediately (§10) and is rejected by `place_order()` if a stale client tries anyway.

### 5.5 Localization

Item names are **content**, not UI strings. They live in rows:

```
menu_item_translations (tenant_id, menu_item_id, locale, name, description)
```

The customer app picks a locale from the URL or a toggle, falls back to the base row when a translation is missing, and never blocks on a missing translation. This also affects print: Devanagari on 80mm thermal paper needs a font the printer actually has, or the KOT must fall back to the base-locale name (§17.4).

UI chrome ("Add to cart", "Your order") uses ordinary i18n string files. The two are separate systems and should not be merged.

### 5.6 Kitchen routing

One order can span stations — a biryani to the main kitchen, a lassi to the bar, a gulab jamun to the sweets counter. `menu_item_station` maps items to stations; `place_order()` fans a single order into one `kitchen_ticket` per station (§13.4). A restaurant with one kitchen has one station and never notices the machinery.

---

## 6. State machines

Five machines. Each has a diagram, a legal-transition table, and named guards. Illegal transitions are rejected in the database, not merely absent from the UI.

### 6.1 Table

```
                ┌──────────────┐
       ┌───────▶│  available   │◀─────────┐
       │        └──────┬───────┘          │
       │               │ session approved │ cleaned
       │               ▼                  │
       │        ┌──────────────┐   ┌──────┴──────┐
       │        │   occupied   │──▶│  cleaning   │
       │        └──────┬───────┘   └─────────────┘
       │               │ session closed  ▲
       │               └─────────────────┘
       │
       │        ┌──────────────┐
       └────────│   disabled   │  (admin took it out of service)
                └──────────────┘
```

| From | To | Trigger | Guard |
|---|---|---|---|
| available | occupied | session approved | no other live session on this table |
| occupied | cleaning | session closed | session is `closed` or `voided` |
| cleaning | available | staff marks clean | — |
| available | disabled | admin | no live session |
| disabled | available | admin | — |

Table status is **derived state** — it is a denormalised convenience for the floor view, recomputed from sessions. It is never the authority. If the two disagree, sessions win.

### 6.2 Dining session

The most important machine. It is what makes ordering safe.

```
   scan QR
      │
      ▼
┌───────────┐   staff rejects    ┌───────────┐
│ requested │───────────────────▶│ rejected  │
└─────┬─────┘                    └───────────┘
      │ staff approves
      ▼
┌───────────┐   TTL passes /     ┌───────────┐
│  active   │───staff expires───▶│  expired  │
└─────┬─────┘                    └───────────┘
      │ bill requested
      ▼
┌────────────────┐
│ bill_requested │──── no new orders accepted from here on
└─────┬──────────┘
      │ fully paid
      ▼
┌───────────┐
│  closed   │
└───────────┘

      ┌──────────┐   staff voids (walkout, error) — from any pre-closed state
      │  voided  │◀──────────────────────────────────────────────────────────
      └──────────┘

      ┌──────────┐   merged into another session (§14.1)
      │  merged  │
      └──────────┘
```

| From | To | Trigger | Guard |
|---|---|---|---|
| — | requested | customer scans a valid table token | table not `disabled`; no live session on table |
| requested | active | staff approves | approver is staff of this outlet |
| requested | rejected | staff rejects, or TTL on the request | — |
| active | bill_requested | customer or staff requests bill | ≥1 non-cancelled order item |
| active | expired | `expires_at` passed | no unpaid bill |
| active | voided | staff voids | reason required, audited |
| bill_requested | active | staff reopens (customer wants more) | ⚑ audited; no bill yet issued |
| bill_requested | closed | payments sum ≥ bill total | bill issued and fully settled |
| bill_requested | voided | staff voids (walkout) | reason required, audited |
| any pre-closed | merged | merged into another session | §14.1 |
| closed | — | terminal | — |

**Rule: at most one live session per table.** Enforced by a partial unique index, not by application logic:

```sql
CREATE UNIQUE INDEX one_live_session_per_table
  ON dining_sessions (tenant_id, table_id)
  WHERE status IN ('requested','active','bill_requested');
```

This is the constraint that defeats the "scan every QR in the restaurant" attack and the "two phones both open a session" race, atomically, at the database level. No amount of application-layer checking is as reliable.

**`bill_requested → active` is deliberately allowed but audited.** Real customers order one more chai after asking for the bill. Forbidding it would make staff work around the system, which is worse. It is blocked once an invoice has actually been issued — at that point the bill is immutable (transcript rule 10) and the extra order becomes a new bill on the same session.

### 6.3 Order

```
 draft ──▶ placed ──▶ acknowledged ──▶ preparing ──▶ ready ──▶ served ──▶ completed
   │         │             │              │
   │         ▼             ▼              ▼
   └──▶  cancelled     cancelled ⚑    cancelled ⚑
```

`draft` exists only client-side (the cart) and is never persisted server-side. An order becomes real at `placed`.

| From | To | Trigger | Guard |
|---|---|---|---|
| draft | placed | `place_order()` | session `active`; items available; idempotency key unused |
| placed | acknowledged | kitchen taps Acknowledge | actor is kitchen/admin for the station |
| placed | cancelled | customer or staff | **not yet acknowledged** |
| acknowledged | preparing | kitchen | — |
| acknowledged / preparing | cancelled | staff only ⚑ | reason required, audited, food-cost implication |
| preparing | ready | kitchen | — |
| ready | served | waiter | — |
| served | completed | bill issued | — |

**The customer's cancellation window closes at `acknowledged`, not at `preparing`.** The moment a human in the kitchen has seen the ticket, ingredients may be committed. This is the practical line, and it is why acknowledgement is a distinct state rather than a UI nicety.

### 6.4 Order item

Items have their own status because an order is rarely all-or-nothing — the kitchen may 86 one dish out of four.

```
 ordered ──▶ acknowledged ──▶ preparing ──▶ ready ──▶ served
    │              │
    ├──────────────┴──▶ cancelled   (by customer pre-ack, by staff post-ack ⚑)
    └─────────────────▶ unavailable (kitchen: "we're out of paneer")
```

| From | To | Trigger | Guard |
|---|---|---|---|
| — | ordered | `place_order()` | item available and priced server-side |
| ordered | acknowledged | station ticket acknowledged | propagates from the ticket |
| ordered | cancelled | customer or staff | pre-acknowledgement for customers |
| ordered | unavailable | kitchen | auto-86's the item for the business day |
| acknowledged | preparing | kitchen | — |
| acknowledged | cancelled | staff only ⚑ | reason required, audited |
| acknowledged | unavailable | kitchen | discovered mid-prep; customer notified |
| preparing | ready | kitchen | — |
| preparing | cancelled | staff only ⚑ | reason required; food cost incurred |
| ready | served | waiter | — |
| served | — | terminal (billable) | — |
| cancelled / unavailable | — | terminal (never billed) | — |

`unavailable` is distinct from `cancelled`: it is the kitchen's rejection, it triggers a customer-visible notice, it auto-86's the item for the rest of the business day, and it never appears on the bill. The parent order's status is the *least advanced* status among its non-terminal items.

### 6.5 Kitchen ticket

```
 queued ──▶ acknowledged ──▶ preparing ──▶ ready ──▶ collected
    │
    └──▶ escalated   (unacknowledged past threshold — §11.4)
```

| From | To | Trigger | Guard |
|---|---|---|---|
| — | queued | `place_order()` fan-out | one ticket per station per order |
| queued | acknowledged | kitchen taps Acknowledge | actor scoped to the station; version match |
| queued | escalated | `ack_escalation_seconds` elapsed | automatic; no human action |
| escalated | acknowledged | kitchen taps Acknowledge | clears the escalation |
| acknowledged | preparing | kitchen | version match |
| preparing | ready | kitchen | version match |
| ready | collected | waiter picks up | — |
| any | cancelled | all items cancelled or unavailable | derived, not directly settable |

`escalated` is not a dead end; it is a flag that surfaces the ticket on the waiter and admin screens with an alarm. It clears when someone acknowledges. Note it is reachable only from `queued` — a ticket a human has already seen cannot escalate, because escalation exists to detect *absence of attention*, not slow cooking.

### 6.6 Bill and payment

```
Bill:     draft ──▶ issued ──▶ settled ──▶ closed
                       │
                       └──▶ voided ⚑  (admin only, reason required, invoice number retained)

Payment:  recorded ──▶ confirmed
              │
              └──▶ reversed ⚑ (audited; never deleted)
```

| Guard | Rule |
|---|---|
| `draft → issued` | Invoice number allocated (§15.5). Session locked. **Bill contents become immutable.** |
| `issued → settled` | `SUM(payments.amount) >= bill.grand_total` |
| `issued → voided` | Admin only, reason required. Invoice number is **not** reused — the void is recorded against it, preserving gaplessness. |
| any → deleted | **Impossible.** No DELETE grant. |

---

## 7. Trust boundaries and the RPC surface

### 7.1 The uncomfortable fact about this architecture

The original design was "the browser talks directly to Supabase; RLS protects everything." That is a fine model for reading a menu. It is **not safe for the money path**, and this document is explicit about why:

> The Supabase anon key is public. It ships inside the JavaScript bundle. Anyone can open DevTools, copy the project URL and the key, and from that moment they hold a fully-authenticated PostgREST client pointed at our production database. They can issue any request that RLS does not explicitly forbid — from a script, at any rate, forever.

So consider what a naive client-side insert permits:

```js
// If the client is allowed to INSERT into order_items, this is a valid request:
await supabase.from('order_items').insert({
  order_id: myOrder,
  menu_item_id: pizzaId,
  qty: 1,
  unit_price_paise: 100      // ← ₹1 pizza
});
```

RLS can check *who you are* and *which rows you may touch*. It cannot easily check *that the number you sent matches the menu*. Writing a policy expressive enough to validate prices, variant coherence, modifier `min`/`max` rules, availability, session liveness and tax class — for every write — means encoding the entire business rulebook into `WITH CHECK` expressions. That is unmaintainable and one missing clause from a breach.

### 7.2 The resolution

**All state changes go through `SECURITY DEFINER` Postgres functions. Clients get no write grants on business tables.**

```sql
REVOKE INSERT, UPDATE, DELETE ON orders, order_items, order_item_modifiers,
       kitchen_tickets, bills, bill_lines, payments, discounts, audit_log
  FROM anon, authenticated;
```

This preserves "no backend server" — the logic lives in Postgres, which we already run and do not have to operate — while closing the hole. It is the central architectural decision of this document (ADR-002).

```
        WHAT THE CLIENT MAY ASSERT          WHAT THE SERVER DERIVES
        ──────────────────────────          ───────────────────────
        "this menu_item_id"          ──▶    is it active? available? this tenant's?
        "quantity 2"                 ──▶    within 1..99?
        "variant: Full"              ──▶    does it belong to that item?
        "modifiers: [extra cheese]"  ──▶    satisfies min/max of its group?
        "note: no onion"             ──▶    sanitised, length-capped
        "idempotency key: <uuid>"    ──▶    seen before? return prior result
                                            ────────────────────────────────
                                            tenant_id      ← from JWT
                                            outlet_id      ← from session
                                            session_id     ← from JWT
                                            table_id       ← from session
                                            unit_price     ← from menu_items  ★
                                            tax_rate       ← from outlet config ★
                                            tax_class      ← from menu_items  ★
                                            station        ← from menu_item_station
                                            timestamps     ← from now()
```

★ The three that matter most. **The client never sends a price, a tax rate, or a total.** Not as a hint, not for display validation, not "for convenience". If an amount appears in a request body, that is a bug.

### 7.3 The complete RPC surface

Every write in this system is one of these. There are no others. If a feature needs a write not on this list, the list is what changes — not the grants.

| Function | Caller | Guards |
|---|---|---|
| `request_session(table_token, guests)` | customer (anon) | token valid; table active; no live session; rate-limited; Turnstile |
| `approve_session(session_id, guests)` | staff | staff of this outlet; session `requested` |
| `reject_session(session_id, reason)` | staff | as above |
| `place_order(items[], note, idem_key)` | customer, staff | session `active`; items available & priced server-side; variant/modifier coherence; qty bounds; idempotency |
| `cancel_order_item(item_id, reason)` | customer, staff | customer only pre-`acknowledged`; staff post-ack requires reason, audited |
| `acknowledge_ticket(ticket_id, version)` | kitchen | optimistic version match; station scope |
| `advance_ticket(ticket_id, to_status, version)` | kitchen | legal transition; version match |
| `mark_item_unavailable(menu_item_id, until)` | any staff | outlet scope; sets 86 + rejects affected pending lines |
| `mark_served(order_id \| item_ids[])` | waiter, cashier | items `ready` |
| `request_bill(session_id, split_spec?)` | customer, staff | session `active`; ≥1 billable item |
| `apply_discount(bill_id, type, value, reason)` | cashier ⚑ | within role cap; reason required; audited |
| `issue_bill(bill_id)` | cashier | allocates invoice number; locks bill; computes totals |
| `record_payment(bill_id, method, amount, ref)` | cashier | `SUM(payments) <= grand_total`; no double-record via idem key |
| `void_bill(bill_id, reason)` | admin ⚑ | reason required; number retained; audited |
| `close_session(session_id)` | staff | bill settled, or voided with reason |
| `merge_sessions(src, dst)` | staff | §14.1 guards |
| `move_session(session_id, to_table)` | staff | target table free |
| `split_session_bill(session_id, spec)` | cashier | §14.4 guards |
| `rotate_table_token(table_id)` | admin | audited |
| `heartbeat(device_id, surface)` | staff surfaces | §11.3 |

**Reads** remain direct PostgREST queries governed by RLS — menus, order status, floor view, reports. Reads are where RLS earns its keep; writes are where it is insufficient.

### 7.4 Anatomy of the most security-sensitive function

`place_order()` is where an attacker's money is made or lost. Sketch:

```sql
CREATE FUNCTION place_order(p_items jsonb, p_note text, p_idem uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp          -- ★ never omit; see §25 T1
AS $$
DECLARE
  v_session dining_sessions%ROWTYPE;
  ...
BEGIN
  -- 1. Identity comes from the token, never from arguments.
  SELECT * INTO v_session
    FROM dining_sessions
   WHERE tenant_id = auth_tenant_id()
     AND id        = auth_session_id()
   FOR UPDATE;                              -- ★ lock: blocks the bill race (§13.5)

  -- 2. Re-check liveness NOW. A JWT outlives the session it was minted for.
  IF v_session.status <> 'active' THEN
    RAISE EXCEPTION 'session_not_active' USING ERRCODE = 'P0001';
  END IF;
  IF v_session.expires_at < now() THEN
    RAISE EXCEPTION 'session_expired';
  END IF;

  -- 3. Idempotency: replay returns the original result, never a second order.
  SELECT result INTO v_prior FROM order_idempotency
   WHERE tenant_id = v_session.tenant_id AND key = p_idem;
  IF FOUND THEN RETURN v_prior; END IF;

  -- 4. Rate limit: N orders per session per minute.
  PERFORM assert_order_rate_ok(v_session.id);

  -- 5. For each line: resolve price, tax and availability FROM THE DATABASE.
  --    Any price supplied by the caller is ignored — there is no parameter for it.
  --    Validates: item active, not 86'd, in schedule, belongs to this tenant,
  --    variant belongs to item, modifier groups satisfy min/max, qty in 1..99.

  -- 6. Insert order + items with snapshotted name/price/tax_rate/tax_class.
  -- 7. Fan out into one kitchen_ticket per station.
  -- 8. Record idempotency result, write audit_log, broadcast to staff channels.
END;
$$;
```

Five details that are load-bearing:

1. **`SET search_path`** — without it, a `SECURITY DEFINER` function can be hijacked by a caller-controlled schema shadowing a table or operator. This is the classic Postgres privilege-escalation bug.
2. **`FOR UPDATE` on the session** — serialises order placement against bill generation. Without it, an item can be added between total computation and bill issue, and the customer eats it for free (§13.5).
3. **Liveness re-checked on every call, not at mint time** — a session JWT may be valid for two hours; the session it refers to might have been closed twenty minutes ago. Checking only at token issue is the single most likely security bug in this design (§25, T3).
4. **No price parameter exists in the signature** — the safest input validation is an input that cannot be supplied.
5. **Idempotency before any write** — a retry on a flaky connection must return the original order, not create a second one.

---

## 8. QR and session trust model

### 8.1 The two attacks this must survive

1. **URL tampering.** A customer at table 18 opens `/table/18`, changes it to `/table/15`, and orders food to someone else's bill.
2. **Deferred replay.** Someone photographs the QR, goes home, and orders at 2am. Or a competitor prints the code and floods the kitchen.

Both come from the same root cause: **the QR was treated as an identifier rather than a credential.**

### 8.2 What the QR contains

Not this:

```
https://order.example.com/table/18          ✗ guessable, enumerable, editable
```

This:

```
https://order.example.com/t/7pQ2vK9mXbF4nR8sT1wY3zA6
                            └──────── 128-bit random, base62 ────────┘
```

| Property | Requirement | Reason |
|---|---|---|
| Entropy | ≥128 bits from a CSPRNG | Defeats enumeration |
| Structure | None — no table number, no tenant, no checksum with meaning | Tokens must be opaque; anything readable is a hint |
| Sequence | Never sequential or time-ordered | Adjacent tokens must not be derivable |
| Lifetime | Stable (QRs are printed and laminated) | Reprinting is a physical cost we impose on the restaurant |
| Rotation | Per table, individually | A single compromised sticker must not force reprinting all 30 |

The token identifies **a table**, and only a table. It is not authorisation to order. It is a claim that gets validated, exchanged, and then never trusted again.

### 8.3 Why a permanent token is safe

A stable secret printed on a public wall is not much of a secret. Anyone who eats there can photograph it. This is fine, because **the token alone does nothing.** It can only ever produce a session in `requested` state, which is inert until a human on staff approves it.

The token is a *pointer*. Approval is the *authorisation*. Keeping these separate is what lets the QR be permanent and public while ordering stays controlled.

### 8.4 The session handshake

```
CUSTOMER                    SERVER                      STAFF DEVICE
   │                          │                              │
   │  scan → GET /t/<token>   │                              │
   ├─────────────────────────▶│                              │
   │                          │ token → table (constant-time)│
   │                          │ table active? no live sess?  │
   │                          │ rate limit + Turnstile ok?   │
   │                          │                              │
   │                          │ create session (requested)   │
   │                          │ mint anon JWT:               │
   │                          │   session_id, tenant_id,     │
   │                          │   outlet_id, table_id        │
   │                          │   TTL 15 min (pre-approval)  │
   │◀─────────────────────────┤                              │
   │                          │──── realtime broadcast ─────▶│
   │  "Waiting for staff…"    │                    ┌─────────────────────┐
   │  shows code: 4821        │                    │ Table 12 · code 4821│
   │                          │                    │ 2 guests            │
   │                          │                    │ [Approve] [Reject]  │
   │                          │                    └─────────────────────┘
   │                          │◀──── approve_session ────────┤
   │                          │ status → active              │
   │                          │ expires_at = now + 90 min    │
   │◀─── menu unlocked ───────┤                              │
   │                          │                              │
   │  place_order()           │ ★ re-check status = active   │
   ├─────────────────────────▶│ ★ re-check expires_at > now  │
   │                          │   EVERY TIME. Not once.      │
```

**The 4-digit code shown to the customer** solves a real floor problem: the waiter needs to know *which* of the three people waving at them just scanned. The customer reads out "4821". It is display-only, never an authentication factor, and it is scoped to live sessions in one outlet so collisions are handled by re-rolling.

### 8.5 Why approval, and why it is configurable

Staff approval is the default because it is the only mechanism on the list that actually works:

| Mechanism | Blocks remote ordering? | Verdict |
|---|---|---|
| Table number in URL | No — trivially edited | Rejected |
| Opaque token alone | No — photograph it once | Necessary, insufficient |
| Geolocation | Partially — user can deny, and GPS is poor indoors | Rejected as a gate; optional signal only |
| Wi-Fi / IP range | Partially — many venues have no controlled network; mobile data bypasses it | Optional signal only |
| Session TTL | Delays, does not prevent | Necessary, insufficient |
| **Staff approval** | **Yes** — a human confirms a body is in a chair | **Default** |

Geolocation and Wi-Fi checks are available as *signals* that can auto-approve when the restaurant opts in, but never as the sole gate. Nothing that a user can deny with a permission prompt can be load-bearing.

Some restaurants will find approval too much friction at a busy counter. `require_session_approval` is therefore tenant configuration (§20). When disabled, an approved session is created on scan, and the TTL plus table-occupancy check carry the whole load. The document is honest that this is weaker, and the setting says so in the admin UI.

### 8.6 The session token

Supabase anonymous sign-in, with session facts pinned into `app_metadata` — **not** `user_metadata`, which the user can rewrite:

```jsonc
{
  "sub": "anon-uuid",
  "is_anonymous": true,
  "app_metadata": {          // server-controlled; safe for authorisation
    "tenant_id":  "…",
    "outlet_id":  "…",
    "session_id": "…",
    "table_id":   "…"
  },
  "exp": 1784650000          // short — see below
}
```

**Access-token TTL is short (15 minutes) with silent refresh.** The refresh is what re-checks reality. A long-lived token is a standing permission slip that outlives the situation that justified it: the party has paid and left, the table has been cleaned and reseated, and their old token is still valid.

Even with short tokens, **every RPC re-reads the session row and re-checks status and expiry.** Token validity proves who minted it, not that the situation still holds. This is stated three times in this document on purpose (§7.4, here, §25 T3) because it is the mistake most likely to be made during implementation.

### 8.7 Multiple phones at one table

Common and desirable — four friends each browse on their own phone. Each gets a distinct anonymous user, all bound to the same `session_id`, tracked in `session_devices`.

Consequences, all intended:

- Any device may add to the shared session; all orders land on one bill.
- Every device sees the whole table's running order — they are one party.
- The bill is per session, so splitting is a billing operation (§14.4), not an identity operation.
- Losing a phone loses nothing; the session lives on the server.

### 8.8 Physical design

Software correctness does not survive bad physical deployment:

- **Table tents over stickers** where possible — stickers get scrubbed off by cleaning staff and swapped between tables during rearrangement.
- **The printed card shows the table label in human-readable text** ("Table 12"). If someone swaps the cards, the customer sees the mismatch and says something. Detected mismatch beats silent misrouting.
- **A short numeric fallback code** printed beside the QR (`order.example.com` → enter `4821`) for cracked cameras, scratched codes and older phones. It maps to the same token server-side and is rate-limited hard, because a 4-digit code is brute-forceable — it is scoped to one outlet, valid only while the table is free, and locked out after a handful of attempts.
- **Lamination**, because thermal-printed paper on a restaurant table has a lifespan measured in weeks.
- Rotation reprints **one** table's card, never the whole set.

---

## 9. Multi-tenancy and RLS

### 9.1 Model: shared schema, `tenant_id` everywhere

One database, one schema, one set of tables. Every tenant-owned row carries `tenant_id`. Isolation is enforced by RLS plus composite foreign keys (§4.3).

The alternatives were considered and rejected:

| Model | Verdict |
|---|---|
| Database per tenant | Migration cost is O(tenants) and manual. A solo maintainer cannot run 200 migrations. Connection pools explode. |
| Schema per tenant | Same migration problem, slightly cheaper. Postgres degrades with thousands of schemas. |
| **Shared schema + RLS** | **Chosen.** One migration, one backup, one connection pool. The risk — a single policy bug leaks everything — is mitigated by composite FKs, default-deny, and an isolation test suite (§27.3). |

Honest statement of the trade: shared schema concentrates risk. One missing `ENABLE ROW LEVEL SECURITY` exposes every tenant at once. That is why §27.3 exists and why it is not optional.

### 9.2 Claims plumbing

`tenant_id` reaches Postgres in the JWT and is read through stable helpers, so that policies never re-parse JSON:

```sql
CREATE FUNCTION auth_tenant_id() RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT NULLIF(
    current_setting('request.jwt.claims', true)::jsonb
      -> 'app_metadata' ->> 'tenant_id', ''
  )::uuid
$$;

-- Also: auth_outlet_id(), auth_session_id(), auth_staff_id(), auth_role()
```

Staff claims are injected by a **Custom Access Token Auth Hook** at token issue, reading from `staff`. Anonymous customer claims are set by `request_session()` when the session is created.

**`app_metadata` only.** `user_metadata` is writable by the authenticated user; storing `tenant_id` or `role` there means the user assigns their own permissions. This is a known Supabase footgun and it is fatal here.

**Claims are stale by design.** A JWT is a snapshot. Deactivating a staff member does not invalidate their existing access token. Mitigations: short access-token TTL (15 min), refresh-token revocation on deactivation, and — for the operations that matter — a live `staff.active` check inside the RPC rather than reliance on the claim.

### 9.3 Policy pattern

Default-deny is the foundation:

```sql
ALTER TABLE <every_table> ENABLE ROW LEVEL SECURITY;
ALTER TABLE <every_table> FORCE ROW LEVEL SECURITY;   -- applies to the owner too
```

Read policies are narrow and role-shaped:

```sql
-- Staff read their own tenant, scoped to their outlet.
CREATE POLICY staff_read_orders ON orders FOR SELECT TO authenticated
USING (
  tenant_id = auth_tenant_id()
  AND outlet_id = auth_outlet_id()
  AND auth_role() IN ('waiter','kitchen','cashier','admin','owner')
);

-- Customers read ONLY their own session. Never a table, never a tenant.
CREATE POLICY customer_read_own_orders ON orders FOR SELECT TO authenticated
USING (
  tenant_id  = auth_tenant_id()
  AND session_id = auth_session_id()
  AND session_id IS NOT NULL
);
```

The `session_id IS NOT NULL` clause is not redundant. Counter and parcel orders have `session_id = NULL`; without it, a `NULL = NULL` comparison quirk or a customer with a null claim could match rows they must never see. Policies are written so that a missing claim yields *no rows*, never *all rows*.

**Writes have no policies at all**, because they have no grants (§7.2). A table with `INSERT` revoked cannot be inserted into regardless of policy.

### 9.4 The audit checklist

Run before every release. Each item has failed in real Supabase deployments:

- [ ] Every table in `public` has RLS **enabled and forced**. Query `pg_tables` and assert zero exceptions.
- [ ] No policy uses `USING (true)` for `anon` or `authenticated`.
- [ ] Every view is `WITH (security_invoker = true)`. A normal view runs as its owner and **bypasses the underlying table's RLS entirely** — a favourite way to leak an entire tenant table through a "harmless" reporting view.
- [ ] Every `SECURITY DEFINER` function sets `search_path`.
- [ ] No `SECURITY DEFINER` function accepts a `tenant_id` parameter from the caller.
- [ ] `EXECUTE` on functions revoked from `PUBLIC`, granted explicitly.
- [ ] Sequence `USAGE` not granted where it would leak row counts.
- [ ] Storage buckets are private; policies path-scope objects by `tenant_id`.
- [ ] Realtime authorization policies exist on `realtime.messages` for every channel pattern.
- [ ] `service_role` key appears in **zero** client bundles — verify by grepping the built assets in CI.

### 9.5 Storage

Menu images only. Path convention makes the policy trivial and guessing useless:

```
menu/<tenant_id>/<outlet_id>/<item_id>/<random>.webp
```

Private bucket. Reads go through signed URLs or a public CDN path for menu images specifically (they are not secret, and serving them through Cloudflare's cache is how we avoid egress cost — §25 T6). Uploads are admin-only, size-capped, MIME-sniffed, re-encoded server-side to WebP, and **SVG is rejected outright** — an SVG is a script container and an uploaded one is stored XSS.

---

## 10. Realtime design

### 10.1 The constraint nobody plans for

Supabase Realtime bills and caps on **concurrent connections**: 200 on Free, 500 on Pro, then $10 per additional 1,000. That number, not database size, is what limits how many restaurants fit on one project.

Naive arithmetic for a 20-table restaurant at dinner rush:

```
 20 customer phones          20
  2 kitchen screens           2
  1 cashier terminal          1
  2 waiter phones             2
  1 admin/owner phone         1
                            ────
                             26 concurrent connections per restaurant

 500 (Pro) ÷ 26  ≈  19 restaurants per project      ← unacceptable
```

Nineteen tenants per project makes the unit economics fail immediately (§23).

### 10.2 The fix: customers poll, staff subscribe

Customer phones are the overwhelming majority of connections and the least latency-sensitive participants. A customer watching "Preparing… → Ready" does not need sub-second updates; five seconds is imperceptible in a restaurant.

```
 SURFACE          TRANSPORT               WHY
 ───────          ─────────               ───
 Customer         poll every 5s           20 of 26 connections eliminated.
                  (10s when backgrounded,  Latency irrelevant at human timescales.
                   stop after 2 min idle)  Cheap: one indexed query on session_id.

 Kitchen (KDS)    realtime, private ch.   Seconds matter. Food is waiting.
 Waiter           realtime, private ch.   Needs "ready" the moment it happens.
 Cashier          realtime, private ch.   Needs bill-request instantly.
 Admin            realtime (lazy)         Only while a live screen is open.
```

Revised arithmetic:

```
  2 kitchen + 2 waiter + 1 cashier + 1 admin  =  6 per restaurant
  500 ÷ 6  ≈  83 restaurants per Pro project     ← workable
```

Polling is not a downgrade here. It is also **more robust**: a poll self-heals after a network drop with no reconnect logic, no missed-message gap, and no subscription state to resynchronise. The customer surface becomes the simplest thing in the system.

### 10.3 Broadcast, not `postgres_changes`

For the staff channels, `realtime.broadcast_changes()` on private channels, driven by triggers — not `postgres_changes`.

The reason is how authorization works. With `postgres_changes`, **every change is re-authorized per subscriber**: one insert with 100 subscribers produces 100 authorization reads. It processes on a single thread to preserve ordering, so it becomes a database bottleneck exactly when the restaurant is busiest. Broadcast evaluates the channel's authorization policy once at subscribe time, then fans a single message out to everyone on the channel.

```
postgres_changes                    broadcast
────────────────                    ─────────
INSERT order                        INSERT order
   │                                   │
   ├─ authorize for sub 1  (read)      └─ trigger → realtime.broadcast_changes()
   ├─ authorize for sub 2  (read)            │
   ├─ … × N                                  └─ one message → fan out to channel
   └─ single-threaded, ordered
      → bottleneck under load             → scales with connection count
```

Channel naming is tenant- and outlet-scoped, with authorization policies on `realtime.messages`:

```
tenant:<tenant_id>:outlet:<outlet_id>:kds:<station_id>     kitchen, per station
tenant:<tenant_id>:outlet:<outlet_id>:floor                waiter — sessions, tables, ready items
tenant:<tenant_id>:outlet:<outlet_id>:cashier              bill requests, payments
tenant:<tenant_id>:outlet:<outlet_id>:admin                everything, lazily subscribed
```

A subscription to another tenant's channel must fail at the authorization policy. This is tested explicitly (§27.3) because a channel-name typo that grants a wildcard is a silent cross-tenant leak that no other layer catches.

### 10.4 What is broadcast

Events carry **identifiers and a version, not full payloads**:

```jsonc
{ "type": "order.placed",  "order_id": "…", "station_id": "…", "v": 1 }
{ "type": "ticket.ready",  "ticket_id": "…", "table_label": "12", "v": 4 }
{ "type": "session.requested", "session_id": "…", "table_label": "12", "code": "4821" }
{ "type": "item.86",       "menu_item_id": "…" }
```

The client refetches through RLS-protected reads. This means a broadcast can never leak data the recipient could not already query — the message is a *hint to refetch*, not a data channel. It also keeps messages under limits and makes replay-after-reconnect trivial.

---

## 11. Order acknowledgement and KDS liveness

### 11.1 The failure this prevents

This is the most dangerous silent failure in the system, and the original design had no defence against it.

```
 Customer orders  ──▶  order lands in DB  ──▶  broadcast sent  ──▶  ??? 

 Meanwhile in the kitchen:
   · the tablet screen has slept
   · the browser tab is in the background and throttled
   · the WebSocket dropped and never reconnected (no error surfaced)
   · someone switched tabs to check a delivery app
   · the tablet is charging, face down, behind the pass

 Result: the order is never cooked. The customer waits 40 minutes.
         The restaurant blames the app. They are right to.
```

Delivery to a screen is **not** proof of attention. A system that considers `INSERT` + `broadcast` to be "the kitchen has the order" is lying to itself. Correctness here requires noticing *absence*.

### 11.2 Acknowledgement as a first-class state

`placed → acknowledged` is a distinct transition requiring a deliberate human tap (§6.3). It carries meaning at three levels:

- **Operationally** — a human has read this ticket.
- **Commercially** — it is the moment the customer's cancellation window closes, because ingredients may now be committed.
- **Diagnostically** — the gap between `placed_at` and `acknowledged_at` is the single best health metric this system produces. It measures the kitchen's real responsiveness and, if it degrades, tells us something is wrong before the restaurant calls.

### 11.3 Liveness: heartbeat, not hope

Every staff surface calls `heartbeat(device_id, surface)` every 20 seconds and writes to `device_heartbeats`.

```
 KITCHEN TABLET                          WAITER / ADMIN VIEW
 ──────────────                          ───────────────────
 heartbeat every 20s  ──────────────▶    ┌──────────────────────────┐
                                         │ Kitchen (Main)   ● 4s ago│  healthy
 (screen sleeps)                         │ Kitchen (Bar)    ● 3s ago│
 (no heartbeat)       ─── silence ──▶    │ Kitchen (Main)  ⚠ 2m ago │  WARNING
                                         └──────────────────────────┘
```

A kitchen screen that has stopped reporting is **visible to the waiter and the owner within a minute**, not discovered by an angry customer. It converts an invisible failure into a visible one, which is the only thing that reliably gets it fixed.

Client-side defences on the KDS itself:

| Mechanism | Purpose |
|---|---|
| **Screen Wake Lock API** | Keeps the tablet awake while KDS is foregrounded — the single highest-value line of code on this screen |
| **Audio alert** on new ticket | Kitchens are loud and nobody stares at a screen; sound is how it actually gets noticed. Must survive autoplay policy via a one-time user gesture at session start |
| **Page Visibility API** | Detect backgrounding; on return, force a full refetch rather than trusting the socket |
| **Connection state badge** | Big, unmissable "OFFLINE — showing cached orders" bar. Never fail silently |
| **Poll fallback** | If the socket is down >30s, drop to 10s polling automatically |
| **Reconnect reconciliation** | On reconnect, refetch all open tickets; never assume no messages were missed |

### 11.4 Escalation

Unacknowledged tickets escalate on a configurable threshold (default 90 seconds):

```
 placed ──90s──▶ escalated ──────────────▶ surfaces everywhere:
                                             · KDS: ticket turns red, alarm repeats
                                             · Waiter: "Table 12 unseen 2m" banner
                                             · Admin/owner phone: persistent alert
```

Escalation is a state on the ticket (§6.5), not a UI timer, so it survives refresh, device swap and reconnect. It clears on acknowledgement. Repeated escalations across a service are a strong signal for a support conversation, and they appear in the day-end report.

### 11.5 What the customer sees

Honesty beats optimism. The customer's status display reflects **acknowledgement**, not insertion:

```
  Order placed        ✓  8:14 pm
  Kitchen confirmed   ✓  8:14 pm      ← acknowledged, not "placed"
  Preparing           ●  in progress
  Ready               ○
```

If a ticket has not been acknowledged after the threshold, the customer sees *"Taking longer than usual — please check with a staff member"* rather than a cheerful spinner. Telling a customer to look up and speak to a human is a better outcome than an animation while their food does not exist.

---

## 12. Offline, failure and degraded modes

### 12.1 The premise

Restaurant Wi-Fi is bad. Routers sit behind the kitchen, get unplugged for the mixer, and share a consumer broadband line that dies in the rain. Internet outages are the top-cited reason Indian restaurants abandon POS software. **Offline tolerance is the product differentiator**, not a robustness nicety.

### 12.2 Degraded mode per surface

Every surface answers: *what can this person still do when the network is gone?*

| Surface | Fully offline | Behaviour |
|---|---|---|
| **Customer** | Browse cached menu; build a cart | Cannot place an order — an order that the kitchen cannot receive must not appear to succeed. Clear message: "No connection — show this to your waiter." Cart survives in `localStorage`. |
| **Kitchen (KDS)** | **Yes — critical** | All open tickets are cached in IndexedDB. Cook from the cached list. Acknowledge/preparing/ready are queued locally and replayed on reconnect. A kitchen must never stop because of us. |
| **Waiter** | Mostly | View cached floor and orders. Queue mark-served. Cannot approve a new session (needs a server-minted token). |
| **Cashier** | Read-only | View a cached bill; **cannot issue an invoice offline** — gapless numbering requires the server (§15.5). Can record intent-to-pay locally, confirmed on reconnect. |
| **Admin** | Read-only | Menu edits are blocked; they are not urgent, and offline edits create merge conflicts nobody wants to resolve. |

The one deliberate hard "no" is offline invoice issuance. Two offline terminals would both allocate invoice number 41, producing a duplicate that is a genuine tax-compliance defect. The bill can be *computed and shown* offline; the legal invoice number is allocated by the server.

### 12.3 The outbox

Staff writes go through a local write-ahead queue, not directly to the network.

```
   staff action
        │
        ▼
 ┌─────────────────┐   optimistic UI update
 │  IndexedDB      │──────────────────────────▶  screen updates immediately
 │  outbox         │
 │  · op           │
 │  · payload      │
 │  · idem_key ★   │
 │  · attempts     │
 │  · created_at   │
 └────────┬────────┘
          │  online? Background Sync, or an interval timer as fallback
          ▼
     RPC call ──── success ──▶ remove from outbox, reconcile server truth
          │
          ├──── 4xx business error ──▶ surface to user, remove, do not retry
          └──── 5xx / network ───────▶ exponential backoff, retry, keep
```

★ **The idempotency key is generated when the action is queued, not when it is sent.** This is what makes retries safe: three delivery attempts of the same queued mark-ready carry one key and produce one effect.

Background Sync is used where available but treated as an optimisation — browser support is uneven. The queue plus an interval timer is the guarantee; Background Sync just makes it prompter.

### 12.4 Reconnect reconciliation

On reconnect, in order:

1. **Drain the outbox** — local intent first, so the user's actions are not overwritten by stale server state.
2. **Refetch authoritative state** — all open sessions, orders, tickets for this outlet.
3. **Replace local state wholesale.** No merge algorithm. The server is the truth.
4. **Report conflicts explicitly** — if a queued op failed because reality moved on ("that item was already cancelled"), tell the human. Never silently discard.

### 12.5 Conflict rules

| Conflict | Resolution |
|---|---|
| Two devices advance the same ticket | Optimistic version wins; loser refetches, no error shown (idempotent intent — both wanted it ready) |
| Item cancelled server-side, staff marks ready offline | Server wins; staff notified "item was cancelled by customer" |
| Menu price changed while a cart is open | Order placed at the price the **server** holds at placement, not the cart's cached price. If it differs materially, the customer sees a confirmation before it commits (§26) |
| Session closed while a device was offline | Queued orders rejected with `session_not_active`; staff sees an explicit list of what did not go through |
| Item 86'd while in a cart | `place_order()` rejects that line, accepts the rest, and returns a partial result the UI must display |

**`place_order()` is deliberately partial-success.** All-or-nothing would mean one unavailable item silently drops a table's entire order. The RPC returns accepted and rejected lines separately, and the UI must render both.

### 12.6 Failure scenario catalogue

The failure list from the original design, each with its mechanism:

| Scenario | Handling |
|---|---|
| Restaurant Wi-Fi dies | Degraded mode per §12.2; KDS keeps cooking from cache |
| Customer loses internet | Cart persists locally; ordering blocked with a clear message, not a spinner |
| Kitchen refreshes the browser | State is server-side; IndexedDB rehydrates instantly; nothing lost |
| Cashier closes the browser | Bill drafts are server-side; nothing lives only in a tab |
| Power outage | Everything is server-side; devices resume where they were |
| Two customers order simultaneously | Both succeed — separate orders, one session, merged on the bill |
| Duplicate order submission | Idempotency key; second attempt returns the first result |
| Browser Back after placing | Order is server state; Back shows status, never a resubmittable form |
| Page refresh mid-cart | Cart in `localStorage`, keyed by session |
| QR scanned twice | Partial unique index (§6.2) — second scan joins the existing session |
| Session timeout | `expires_at` checked on every RPC; customer sees "Session ended — please ask staff" |
| Supabase outage | §22.3 |

---

## 13. Ordering rules and concurrency

### 13.1 Quantity merging

Ordering the same item three times must produce `Burger ×3`, not three lines — on the KDS, on the bill, everywhere.

Merging happens at two levels, and the distinction matters:

- **Within a cart**, the client merges before submitting.
- **Within a placed order**, `place_order()` merges lines with an identical *signature*.

The signature is `(menu_item_id, variant_id, sorted(modifier_ids), note)`. Two "Paneer Tikka" lines merge **only if** their modifiers and notes match. `Burger` and `Burger (no onion)` are different products to the kitchen and must never collapse — merging them would send the wrong food out.

Across *separate* orders in one session, lines are **not** merged. The kitchen needs to know that the second biryani was ordered twenty minutes after the first. The bill presents them merged for readability while the underlying lines stay distinct.

### 13.2 Cancellation windows

| Who | Window | Requires |
|---|---|---|
| Customer | Until the item is `acknowledged` | Nothing |
| Staff | Until `ready` | Reason, audited |
| Staff | After `ready` / `served` | Reason + it is a **void**, appears in the day-end report ⚑ |
| Anyone | After the bill is issued | Impossible — issue a void bill and re-bill (§6.6) |

The customer's window closes at acknowledgement rather than at "preparing" because that is the moment a human committed to the ticket.

### 13.3 Optimistic concurrency

Two cooks tap "Ready" on the same ticket at the same instant. Without protection, the second write silently overwrites, transitions may run twice, and an "already ready" ticket can regress.

Every mutable business row carries `version`. Every transition RPC takes the version the client last saw:

```sql
UPDATE kitchen_tickets
   SET status = p_to_status, version = version + 1, ...
 WHERE tenant_id = auth_tenant_id()
   AND id = p_ticket_id
   AND version = p_version          -- ★ the guard
   AND status = p_expected_from;    -- ★ transition legality, in the same statement
-- 0 rows updated → someone else moved it. Refetch and re-render.
```

The UX rule: a lost race is **not an error the user sees**. Both cooks wanted the ticket ready; it is ready. The loser's screen silently refreshes. Errors are reserved for cases where the user's intent genuinely cannot be honoured.

### 13.4 Multi-station fan-out

```
 ORDER (table 12)
   ├── Paneer Tikka   ─┐
   ├── Butter Naan    ─┼──▶ ticket #A → Main Kitchen
   ├── Mango Lassi    ───▶ ticket #B → Bar
   └── Gulab Jamun    ───▶ ticket #C → Dessert
```

Rules:

- One `kitchen_ticket` per station per order. Each advances independently.
- The **order** is `ready` only when every ticket is `ready` — otherwise the waiter carries cold naan to a table still waiting on lassi.
- The waiter screen shows per-station progress so they know what is holding the table.
- Single-kitchen restaurants have one station and never see any of this.
- Items with no station mapping fall back to the outlet's default station. An unmapped item must never vanish silently.

### 13.5 The bill race

The highest-value race in the system, and the one an attacker would go looking for:

```
  t0  Cashier: request_bill()   → totals computed  = ₹1,240
  t1  Customer: place_order()   → adds a ₹400 biryani
  t2  Cashier: issue_bill()     → prints ₹1,240
      Result: free biryani.
```

Prevented by locking the session row in **both** paths:

- `place_order()` takes `SELECT … FOR UPDATE` on the session and re-checks `status = 'active'`.
- `request_bill()` takes the same lock and transitions to `bill_requested` inside the transaction.

Whichever commits first wins cleanly. If the bill wins, the order is rejected with `session_not_active` and the customer is told to speak to staff. If the order wins, the bill computes with it included. There is no window between them.

Totals are computed **at `issue_bill()` time from the order lines**, never carried from an earlier screen. A displayed total is a preview; the invoice is authoritative.

### 13.6 Rate limiting

An unhappy customer — or a script with a valid session token — placing 500 orders would flood the kitchen and burn the connection budget.

| Limit | Default | Scope |
|---|---|---|
| Orders per session | 3 / minute, 40 / session | `place_order()` |
| Items per order | 50 | `place_order()` |
| Session requests per table | 5 / 10 minutes | `request_session()` |
| Session requests per IP | 20 / 10 minutes + Turnstile | `request_session()` |
| Numeric fallback code attempts | 5, then 15-minute lockout | short-code lookup |

Limits live in Postgres alongside the RPC, counted in a small table with a time bucket. Staff can freeze a misbehaving session from the floor view, which sets it `voided` and revokes the token.

---

## 14. Table operations and split bills

These were listed as waiter permissions in the original design but never specified. Each mutates sessions in non-obvious ways, and each is a genuine source of billing bugs.

### 14.1 Merge tables

Two tables get pushed together for a larger party.

```
  BEFORE                          AFTER
  Table 4  session A  ₹620        Table 4  session A  ₹1,040   ← survivor
  Table 5  session B  ₹420        Table 5  session B  (merged) ← tombstone
                                           merged_into_id → A
```

Rules:

- Both sessions must be `active` or `bill_requested`. A session with an **issued** invoice cannot be merged — that bill legally exists. Settle or void it first.
- Orders and items move to the survivor; `merged_into_id` on the loser preserves the audit trail.
- Both tables stay `occupied` and both map to the survivor session, so either QR reaches the right bill.
- Audited, with both session IDs recorded.
- Reversible only by splitting (§14.3), never by "unmerge" — an inverse operation on money is a bug factory.

### 14.2 Move a party

Party moves from table 4 to table 9 (draught, better view, table wobbles).

- Target table must have no live session.
- `session.table_id` is updated; orders and tickets are untouched.
- Open KDS tickets **must re-render with the new table label** — a ticket that still says "Table 4" sends food to the wrong place, which is exactly the class of error this system exists to eliminate. The ticket carries `session_id`, and the label is resolved through it rather than snapshotted.
- Source table → `cleaning`, target → `occupied`.

### 14.3 Split a table

One party becomes two — separate bills, separate tables.

- A new session is created on the target table.
- Selected **order items** move to it. Item-level, not order-level: two people who shared one order need it split by item.
- Both sessions bill independently.
- Blocked once an invoice is issued.

### 14.4 Split bills

The common case, and the one that interacts badly with invoice numbering if not thought through.

```
 Session (₹1,240)
   │
   ├── split "by head" (3 ways)      → 3 bills: 414 / 413 / 413  (remainder to the first)
   ├── split "by item"               → each bill carries chosen order_items
   └── split "custom amount"         → arbitrary amounts, must sum exactly to total
```

Design decisions:

- **Each split part is a separate `bill` row and gets its own invoice number.** Three payers legally receive three tax invoices. Sequences stay gapless because each allocation is a normal allocation.
- `bill_lines` maps `order_items` to bills. **A constraint ensures every billable item appears on exactly one bill** — items cannot be double-billed or dropped. This is checked at `issue_bill()` for the whole set, not per bill, so a partially-assigned split cannot be issued.
- **By-head splits split the total, not the items** — tax is computed on the full session, then apportioned, with the rounding remainder assigned to the first part. Splitting per-item tax three ways produces amounts that do not sum to the tax collected, which is a genuine filing defect.
- A split is **reversible until any part is issued**; afterwards, correction is void-and-rebill.
- Bills within a session settle independently. The session closes when all are settled or voided.

---

## 15. Billing and tax engine

The bill is where correctness stops being an engineering concern and becomes a legal one. A wrong invoice is not a bug report; it is a compliance exposure for the restaurant that trusted us.

### 15.1 Pipeline

```
 order_items (immutable snapshots)
        │
        ▼
   line_total   = unit_price × qty  +  Σ modifier prices
        │
        ▼
   subtotal     = Σ line_totals            (integer paise, exact)
        │
        ▼
   discount     applied at bill level, capped by role, reason + actor recorded
        │
        ▼
   taxable_base = subtotal − discount
        │
        ▼
   tax          computed per tax_class group, then split CGST / SGST
        │
        ▼
   round_off    to the nearest rupee, recorded as its own line
        │
        ▼
   grand_total  ─────▶ invoice number allocated ─────▶ IMMUTABLE
```

Once `issue_bill()` returns, the bill is frozen (transcript rule 10). Corrections happen by voiding and re-billing, never by editing.

### 15.2 GST modes

The rate is **tenant configuration, never a constant**. `const GST = 5` is the canonical example of a business rule leaking into code.

| Mode | Rate | ITC | Applies to |
|---|---|---|---|
| `standalone` | 5% | No | Most standalone restaurants, cafés, cloud kitchens — **the default** |
| `specified_premises` | 18% | Yes | Restaurants inside a hotel where **any** room tariff exceeds ₹7,500/night |
| `composition` | 5% flat | No | Turnover ≤ ₹1.5 cr under the composition scheme |
| `unregistered` | 0% | — | Below the registration threshold; no GST on the bill at all |

`composition` is genuinely different, not just a rate: a composition dealer **must not collect tax from the customer** and the bill is a *Bill of Supply*, not a Tax Invoice, carrying the prescribed declaration instead of a tax breakdown. Treating it as "5% with different wording" produces an illegal document.

CGST/SGST split is intra-state (the overwhelmingly common case for dine-in): 5% becomes 2.5% + 2.5%. IGST applies only inter-state, which dine-in essentially never is, but `place_of_supply` is stored so the invoice is well-formed.

### 15.3 The composite-supply edge case

A subtle trap that a naive "one rate per outlet" model gets wrong.

**Food and drink *served* in a restaurant is a composite supply of restaurant service.** Everything on the table — including a cold drink — is taxed at the restaurant service rate (5% standalone). This is true even though aerated drinks sold as goods sit in the 40% slab under GST 2.0.

But a **sealed bottle sold across the counter for takeaway is a supply of goods**, taxed at the goods rate for that product.

```
 Same SKU: 600ml Cola
 ┌────────────────────────────┬───────────────┬───────────────────────┐
 │ Context                    │ Treatment     │ Rate                  │
 ├────────────────────────────┼───────────────┼───────────────────────┤
 │ Served at a table (dine-in)│ composite     │ 5%  restaurant service│
 │ Sealed, sold for takeaway  │ goods         │ 40% aerated beverage  │
 └────────────────────────────┴───────────────┴───────────────────────┘
```

Modelled as: `menu_items.tax_class` plus `is_packaged_good`, resolved against `orders.order_type` (`dine_in` / `takeaway` / `parcel`) at placement, and snapshotted onto the line. The bill engine groups lines by resolved rate.

Most small restaurants will never enable this — it is off by default and only appears when the owner marks an item as a packaged good. It is modelled now because retrofitting a second tax dimension onto issued invoices is not possible.

### 15.4 Rounding

Rounding is specified exactly, because two implementations that disagree by one paisa produce bills that do not reconcile.

1. All money is integer paise throughout. No floats anywhere.
2. Tax per group: `tax = round_half_up(taxable_base × rate_bp / 10000)`.
3. Tax is computed **per tax-class group**, then summed — not per line. Per-line rounding accumulates error across a 30-line bill.
4. CGST = `tax / 2` rounded half-up; SGST = `tax − CGST`. This guarantees the halves sum to the whole rather than drifting.
5. `grand_total` is rounded to the nearest rupee; the delta is stored as an explicit `round_off` line (a legitimate, expected line item on Indian invoices), so the arithmetic on the printed bill visibly adds up.
6. Rounding is done **once**, at the end. Never round intermediate values.

### 15.5 Invoice numbering

Requirements: **gapless**, sequential, unique per tenant per outlet per financial year, and never reused.

Naive approaches and why they fail:

| Approach | Failure |
|---|---|
| `MAX(invoice_no) + 1` | Two concurrent cashiers both read 40, both write 41 |
| Postgres `SEQUENCE` | Sequences deliberately leak numbers on rollback — gaps are a compliance problem |
| `COUNT(*) + 1` | Same race, plus wrong after any void |
| Application-side counter | Multiple devices, no shared truth |

The correct approach is a row lock:

```sql
UPDATE invoice_sequences
   SET last_number = last_number + 1
 WHERE tenant_id = … AND outlet_id = … AND fy = '2026-27' AND series = 'INV'
RETURNING last_number;
```

Inside the same transaction that issues the bill. The `UPDATE` takes a row lock; concurrent issuers serialise behind it. A rollback returns the number to the pool, preserving gaplessness — which is precisely why a sequence is wrong here.

**Financial-year rollover.** India's FY starts 1 April. `fy` is derived from the *business day* of issue (§18.2), not the calendar timestamp, so a bill issued at 00:30 on 1 April for the business day of 31 March lands in the correct year. The composite key means the counter naturally restarts at 1 for the new year with no cron job.

**Voided invoices keep their number.** The number is marked void and never reissued. Removing it would create a gap; reusing it would create a duplicate. Both are defects.

### 15.6 Service charge — a compliance constraint

**Service charge must never be added to a bill automatically.**

The CCPA guidelines of 4 July 2022 prohibit hotels and restaurants from adding service charge automatically or by default, or collecting it under any other name. The Delhi High Court upheld those guidelines on 28 March 2025. The CCPA subsequently took action against 41 restaurants, imposing fines of ₹30,000–50,000 **and mandating changes to their billing software**.

That last clause matters: billing software that auto-adds service charge is itself the instrument of the violation. Our design:

- There is **no** `service_charge_percent` in outlet configuration. The field does not exist.
- A tip/voluntary contribution may be added only as an explicit, customer-initiated action on the payment screen, defaulting to zero, presented as optional.
- It is recorded as `tip`, never as `service_charge`, and never inside the taxable base.
- It cannot be applied by staff on the customer's behalf.

This is a case where the compliant design is also the better product. Restaurants using us are structurally unable to commit this particular violation, and that is worth saying out loud in a sales conversation.

### 15.7 Mandatory invoice fields

Blocking configuration — the first bill cannot be issued until these are set:

| Field | Source | Requirement |
|---|---|---|
| Legal entity name & address | outlet config | Required |
| **GSTIN** | outlet config | Required unless mode is `unregistered` |
| **FSSAI licence number (14-digit)** | outlet config | **Mandatory on every bill/invoice** for food businesses since 1 October 2021. Its absence signals non-registration. |
| Invoice number & date | allocated | Gapless, per §15.5 |
| Document title | derived | "Tax Invoice", or "Bill of Supply" under composition |
| Place of supply | outlet config | State code |
| Line items with taxable value | computed | Per line |
| Tax breakdown | computed | CGST/SGST shown separately with rates |
| HSN/SAC | item config | Optional at our customers' turnover; supported |
| Round off | computed | Shown explicitly |

The admin UI validates GSTIN format (15 characters, checksum) and FSSAI length (14 digits) on entry — a typo here silently defects every invoice until someone notices.

### 15.8 What we deliberately do not build

**e-Invoicing / IRP registration.** Mandatory above ₹5 crore aggregate annual turnover. B2C dynamic QR is required only above ₹500 crore. Our customers are one to two orders of magnitude below both. Building IRP integration speculatively would add a hard external dependency — an outage at the government portal would block billing — for zero customers. Recorded here so the question does not get re-litigated. If a customer ever crosses ₹5 crore, they have outgrown us and should be told so honestly.

---

## 16. Payments

### 16.1 Model: we do not touch the money

The restaurant is paid directly. We are not a payment intermediary, not a merchant of record, and not in the settlement path.

```
 Customer ──── cash ────────────────────▶ Restaurant till
 Customer ──── UPI app ─────────────────▶ Restaurant's bank account
 Customer ──── card machine (theirs) ───▶ Restaurant's bank account
                    │
                    └──▶ Cashier records WHAT happened in our app
```

We record **facts about payments**, not payments. This is a deliberate and consequential choice:

| Consequence | Effect |
|---|---|
| Zero MDR | Bank-to-bank UPI carries zero MDR by mandate. A gateway would add ~2% platform fee on top. |
| No PCI scope | We never see card data. |
| No KYC onboarding | Restaurants sign up in minutes rather than days. |
| No settlement risk | We never hold anyone's money, so we can never lose it, delay it, or freeze it. |
| No refund machinery | Refunds happen the way they already do — cash back, or the restaurant's own UPI. |
| Trust | A tiny vendor asking to sit in the money flow is a hard sell. Not asking removes the objection entirely. |

### 16.2 UPI QR

The bill screen renders a UPI intent QR pointing at the **restaurant's own VPA**:

```
upi://pay?pa=restaurant@okhdfcbank
         &pn=Sharma%20Restaurant
         &am=882.00
         &cu=INR
         &tn=Bill%20INV-2026-27-0041
         &tr=<bill_id>
```

Generated client-side; no round trip, no third party, no fee. The customer pays from any UPI app straight into the restaurant's account.

**We cannot confirm payment programmatically.** Without a gateway there is no callback. The cashier confirms visually — the customer's success screen, or the restaurant's own UPI notification — and taps to record it. This is exactly how these restaurants already operate with a static counter QR, so it adds no work. The `tr` reference lets them match a bill to a bank statement line later, which is more than they have today.

### 16.3 Recording

```
 payments (bill_id, method, amount_paise, reference, received_by, received_at, idem_key)
   method: cash | upi | card | other
```

- Multiple payments per bill — cash plus UPI, or three people paying separately.
- `SUM(payments) <= grand_total` enforced inside `record_payment()`. Overpayment is a data-entry error, not a tip.
- A bill settles when payments reach the total.
- Reversal is a status change with a reason, never a delete.
- Idempotency key prevents the double-tap that records ₹882 twice.

### 16.4 The gateway seam

If online prepayment is ever genuinely needed, `payments` already carries `provider` and `provider_ref`, both null today. Adding a gateway means implementing a webhook Edge Function that calls the same `record_payment()` with `provider = 'razorpay'`. No schema migration, no changes to the bill engine.

The trigger for actually doing this is a specific request from paying customers — not a hypothetical. Recorded here so the seam exists and the work does not.

---

## 17. Printing

### 17.1 The browser cannot talk to a thermal printer

A web page cannot open a USB or Bluetooth ESC/POS printer directly in any reliable, cross-device way. Web Bluetooth is unsupported on iOS, flaky on Android, and requires a user gesture per connection. `window.print()` produces a dialog and a page-formatted document, not a 32-character KOT.

So V1 ships **screen-only KDS**, and printing arrives in V1.1 through a bridge. The data model exists from day one so nothing has to be reshaped.

### 17.2 Architecture

```
  issue_bill() / place_order()
          │
          ▼
   ┌──────────────┐        polled by
   │  print_jobs  │◀───────────────────  Bridge agent
   │  · kind      │                      (small binary or Android app
   │  · payload   │  ──── claims ────▶    on the restaurant's LAN)
   │  · status    │                            │
   │  · attempts  │◀─── acks / fails ──────────┤
   └──────────────┘                            ▼
                                     80mm ESC/POS printer
                                     over Ethernet / LAN (port 9100)
```

- **LAN/Ethernet printers, not Bluetooth.** They have a stable IP, no pairing, no sleep/disconnect cycle, and survive the tablet being replaced.
- The bridge authenticates as a **restricted device identity** scoped to one outlet, able to claim and complete print jobs and nothing else. It never holds a `service_role` key.
- Jobs are claimed with an atomic status transition so two bridges cannot print the same KOT twice.
- Failures are visible on screen: "Kitchen printer offline — 3 jobs pending". A silently failing printer is the same class of bug as a silently failing KDS (§11).
- **The KDS screen remains the source of truth.** The printer is an accelerator. If it dies, service continues.

### 17.3 ESC/POS injection

Customer-supplied text — the "no onion, extra spicy" note — reaches a device that interprets control bytes as commands. Raw pass-through would let a customer send cut, cash-drawer-open, or codepage-change sequences by typing them into an order note.

Before any text reaches a printer:

- Strip all bytes `< 0x20` except a deliberate newline.
- Strip `ESC` (`0x1B`), `GS` (`0x1D`), `FS`, `DLE` entirely.
- Whitelist to printable characters in the target codepage.
- Cap length; truncate visibly rather than wrapping unboundedly.
- Escape before composing the command stream, never after.

The same sanitised text is what renders on the KDS, where React's escaping handles HTML injection but does nothing about control bytes.

### 17.4 Format

| | KOT (kitchen) | Receipt (customer) |
|---|---|---|
| Content | Table, docket no, items, qty, modifiers, notes, timestamp | Full bill, tax breakdown, GSTIN, FSSAI, UPI QR |
| Style | Large, minimal, no prices | Complete, legally formed |
| Width | 80mm / 42 chars | 80mm |
| Trigger | On order acknowledgement, per station | On `issue_bill()` |

Long item names wrap rather than truncate on the KOT — a cook who cannot tell two dishes apart is a wrong-food incident. Non-Latin scripts (§5.5) fall back to the base-locale name unless the printer's codepage is known to support the script; a KOT of question marks is worse than an English one.

---

## 18. Reporting and day-end

### 18.1 What the owner actually opens

Not a dashboard. One page, once a day, at closing. This is the report that catches theft and settles the till, and it is the single most-used screen the owner will ever see.

```
 ═══════════════════════════════════════════════════
  DAY-END · Sharma Restaurant · Fri 20 Jul 2026
  Business day 20 Jul 11:00 → 21 Jul 01:00
 ═══════════════════════════════════════════════════
  Sessions            48        Guests          132
  Orders             157        Avg bill      ₹512

  SALES
    Gross                                 ₹26,140
    Discounts                    (₹1,320)
    Net taxable                           ₹24,820
    CGST 2.5%                                ₹621
    SGST 2.5%                                ₹621
    Round off                                  ₹2
    ─────────────────────────────────────────────
    TOTAL                                 ₹26,064

  SETTLEMENT
    Cash                                  ₹11,200   ← count the drawer
    UPI                                   ₹13,664
    Card                                   ₹1,200
    ─────────────────────────────────────────────
    Collected                             ₹26,064
    Unsettled (open bills)                     ₹0

  EXCEPTIONS                    ← where the money goes missing
    Discounts     6 bills   ₹1,320   Rajesh(4) Priya(2)
    Voided bills  1         ₹  480   Rajesh — "customer left"
    Cancelled after ack  3  ₹  610   Priya — "wrong order"
    Escalated tickets     2          Main kitchen, 8:40pm
 ═══════════════════════════════════════════════════
```

The **exceptions block is the point**. Sales figures are pleasant; discounts, voids and post-acknowledgement cancellations attributed to named staff are what an owner needs. Every entry there is drawn from `audit_log`, which no one can edit.

### 18.2 The business day

A restaurant closing at 1am does not experience two days. Calendar-date reporting splits their night in half and makes every number wrong.

`outlets.business_day_start` (default 05:00 local) defines the boundary: everything from 05:00 to 04:59 the next morning is one business day. Applied consistently to the day-end report, invoice financial-year derivation (§15.5), 86'ing auto-expiry (§5.4), and every metric.

Timezone is per outlet, stored as an IANA name. All timestamps are `timestamptz` in UTC; conversion happens at the edges. **The server's clock is authoritative** — a kitchen tablet with a wrong clock must not be able to shift a bill into a different business day or financial year.

### 18.3 Other reports

Deliberately few:

- **Item sales** — quantity and revenue by item, for a date range. Answers "what should I stop making?"
- **Hourly heatmap** — orders by hour, for staffing.
- **Audit log** — filterable, exportable, read-only.

No cohort analysis, no forecasting, no charts nobody asked for. If the owner cannot use it during the ninety seconds they spend in the app, it should not exist.

Exports are CSV, and **every cell beginning `=`, `+`, `-` or `@` is prefixed with an apostrophe**. A menu item called `=cmd|'/c calc'!A1` would otherwise execute when the owner opens the file in Excel (§25, T7).

---

## 19. Menu onboarding

### 19.1 Why this decides whether we win the account

A restaurant with 200 items will not type them into a form. This is where trials die — not at the architecture, not at the pricing, but at an empty menu screen on day one. Onboarding effort is the real competitor, not Petpooja.

### 19.2 Three paths

**1. CSV import.** A template they can fill, or export from whatever they have. Upload runs a **dry run** that reports every problem before writing anything:

```
  187 rows · 12 categories
  ✓ 179 ready
  ⚠   6 warnings   missing price → will import as unavailable
  ✗   2 errors     duplicate name in "Starters" (rows 44, 61)

  [ Fix and re-upload ]   [ Import 179 valid rows ]
```

Idempotent on re-upload, keyed by `(category, name, variant)`, so correcting a typo and re-uploading updates rather than duplicating.

**2. AI-assisted extraction.** The owner photographs their printed menu or uploads a PDF. A vision model extracts categories, items, variants and prices into the same staging table the CSV path uses.

Critically, **the output is a draft that a human confirms item by item**, side by side with the source image. It never writes directly to the live menu. Extraction will misread ₹180 as ₹I80 and merge two columns; the review step is not optional politeness, it is the correctness mechanism. Getting a 200-item menu from "photograph" to "reviewed and live" in twenty minutes instead of four hours is the difference between a signed customer and an abandoned trial.

**3. Manual entry.** Always available, and the fastest path for a 30-item café. Optimised for speed: keyboard-driven, category at a time, no modal dialogs.

### 19.3 Staging

All three paths write to `menu_import_staging`, and one reviewed commit promotes staged rows into the live menu inside a transaction. This gives a single review UI, a single validation path, atomic commit, and a diff on re-import ("14 prices changed, 3 items new"). Prices at a small restaurant change often enough that re-import ergonomics matter as much as first import.

---

## 20. Tenant configuration registry

### 20.1 The layering

```
        CODE                 identical for every tenant, ever
          ↓
   BUSINESS RULES            one active session per table; no order after bill;
                             history immutable — structural, not configurable
          ↓
     CONFIGURATION           per tenant / per outlet, changeable in the admin UI
          ↓
   RESTAURANT DATA           menu, tables, staff, orders
```

The test for whether something belongs in configuration: **would two reasonable restaurants disagree about it?** If yes, it is configuration. If no, it is a business rule and belongs in code where it cannot be turned off.

"One active session per table" is not configurable — a restaurant that wants two live sessions on one table has a data-modelling misunderstanding, not a preference. "Whether a waiter must approve sessions" is configurable — a busy café and a fine-dining room genuinely differ.

### 20.2 The registry

| Key | Default | Notes |
|---|---|---|
| **Identity** ||
| `legal_name`, `address`, `state_code` | — | Invoice-blocking |
| `gstin` | — | Invoice-blocking unless `unregistered` |
| `fssai_number` | — | **Invoice-blocking**, 14 digits |
| `logo`, `theme_color` | neutral | Customer menu branding |
| `currency` | INR | |
| `timezone` | Asia/Kolkata | IANA |
| **Tax** ||
| `gst_mode` | `standalone` | §15.2 |
| `enable_packaged_goods_tax` | false | §15.3 |
| ~~`service_charge_percent`~~ | — | **Deliberately does not exist** (§15.6) |
| **Sessions** ||
| `require_session_approval` | true | §8.5 |
| `session_ttl_minutes` | 90 | |
| `pending_approval_ttl_minutes` | 15 | |
| `allow_geo_autoapprove` | false | Signal only, never a gate |
| **Ordering** ||
| `allow_customer_cancel` | true | Pre-acknowledgement only regardless |
| `max_orders_per_session` | 40 | |
| `require_note_moderation` | false | Staff approves free-text notes before KDS |
| **Kitchen** ||
| `ticket_sort` | FIFO | or newest-first |
| `ack_escalation_seconds` | 90 | §11.4 |
| `enable_stations` | false | Single kitchen by default |
| **Billing** ||
| `allow_split_bill` | true | |
| `discount_cap_percent` | cashier 10 / admin 100 | Per role |
| `invoice_series` | INV | |
| `round_off_enabled` | true | |
| **Operations** ||
| `business_day_start` | 05:00 | §18.2 |
| `service_hours` | 11:00–23:30 | Used to avoid mid-service suspension (§21.3) |
| `locales` | [en] | §5.5 |

### 20.3 Feature flags

Separate from configuration. Configuration is the restaurant's choice; flags are ours — for staged rollout and for disabling a misbehaving subsystem on one tenant without a deploy. Evaluated server-side and included in the bootstrap payload.

---

## 21. Platform layer

Two products live in one codebase, and conflating them is how a restaurant tool becomes an unmaintainable mess.

```
 ┌──────────────────────────────────────────────┐
 │  LAYER 1 — RESTAURANT PRODUCT                │  used by restaurant staff
 │  menu · tables · sessions · orders · KDS     │  the app
 │  billing · payments · day-end                │
 └──────────────────────────────────────────────┘
 ┌──────────────────────────────────────────────┐
 │  LAYER 2 — PLATFORM                          │  used by us
 │  signup · provisioning · QR generation       │  the business
 │  subscriptions · limits · support · metrics  │
 └──────────────────────────────────────────────┘
```

Layer 1 knows nothing about subscriptions. Layer 2 never reaches into a restaurant's operational data beyond aggregate counts. The boundary keeps the restaurant product simple and lets the platform change without touching what runs a dinner service.

### 21.1 Provisioning

New tenant → create tenant + outlet → seed default station and a starter menu skeleton → create N tables with CSPRNG tokens → generate QR PDFs → create the owner account.

This runs in an Edge Function with `service_role`, because it writes across tenant boundaries. It is the only place that key is ever used, it never runs in response to an unauthenticated request, and it is the highest-privilege code in the system — reviewed accordingly.

QR PDFs are print-ready: table label in large human-readable text, the QR, the short numeric code, and the restaurant's name, sized for a table tent (§8.8).

### 21.2 Subscription

Plans are per outlet, per month, billed by us via the same zero-cost UPI mechanism we recommend to them — with a manual record in the platform console. At this scale, automation is premature.

Limits are enforced where they cost us money: tables, staff accounts, monthly orders, image storage. Enforced server-side in the RPCs.

### 21.3 Suspension must never break a dinner service

**A restaurant suspended at 8:30pm on a Saturday for a failed payment will never forgive us, and will tell every other restaurant owner they know.** The blast radius of getting this wrong is the whole business.

```
 Payment due
      │
      ├─ day 0–7      normal; a quiet in-app banner to the owner only
      │               (never on the customer or kitchen screens)
      │
      ├─ day 8–14     grace; banner escalates; still fully functional
      │
      ├─ day 15+      READ-ONLY DEGRADE, and only outside service_hours:
      │                 · existing sessions complete normally
      │                 · new sessions blocked
      │                 · billing still works — they must be able to
      │                   settle and close their day
      │
      └─ day 30+      fully suspended; data retained 90 days; export available
```

Rules that are not negotiable: a suspension transition **never fires during configured service hours**; an in-progress session always completes; **billing is never disabled** — trapping a restaurant's money behind our payment problem is indefensible; and no suspension state is ever visible to a customer. Our commercial dispute is not their guests' problem.

### 21.4 Platform metrics

Tenants, active outlets, MRR, churn, orders per day per tenant, and a health signal per tenant (KDS heartbeat coverage, escalation rate, error rate). Aggregates only.

The health signal is the useful one: a tenant whose escalation rate is climbing or whose KDS heartbeats are patchy is a support conversation we can start **before** they get angry. For a solo operator, that pre-emptive signal is worth more than any dashboard.

---

## 22. Operations for a solo maintainer

The architecture is shaped by the fact that one person answers every page. This section is not an afterthought; several earlier decisions exist because of it.

### 22.1 Observability

Minimum viable, because anything more will not be maintained:

| Concern | Tool | Alert |
|---|---|---|
| Client errors | Sentry (free tier), both apps | Spike, or any error in a money-path RPC |
| RPC failures | Postgres log + a counters table | Any `place_order` / `issue_bill` failure rate above baseline |
| Uptime | External pinger on a health endpoint | Down 2 minutes |
| KDS liveness | `device_heartbeats` (§11.3) | Tenant with zero heartbeats during service hours |
| Escalations | `kitchen_tickets.escalated` | Tenant escalation rate above baseline |
| Cost | Supabase usage alerts | 70% of MAU, connection, egress or storage limits |

The last row is not routine housekeeping — it is the detector for the cost-attack in §25 T6.

**The two alerts that matter most are tenant-level, not system-level.** "Tenant X's kitchen screen has been silent for 20 minutes during dinner" is more actionable than any server metric, because it lets a solo operator phone a restaurant before the restaurant phones them.

### 22.2 Environments and migrations

Three Supabase projects: `dev` (throwaway), `staging` (schema-identical, seeded), `prod`.

**Every tenant shares one schema. A bad migration breaks every restaurant at once, during dinner.** That risk is the price of shared-schema multi-tenancy (§9.1), and it is managed by discipline:

- **Expand/contract only.** Add nullable column → backfill → start writing → start reading → *later, separately* → drop the old one. A destructive step never ships in the same release as the code that depends on it.
- Never rename or drop in a single deploy. Renames are add-copy-switch-drop across releases.
- Migrations run against staging with production-shaped seed data first.
- Every migration has a written rollback, tested on staging.
- **Deploys happen outside service hours** — before 11:00 or after 01:00 local. There is no business reason to ship at 8pm.
- Migrations are transactional wherever Postgres allows; index creation uses `CONCURRENTLY`.

### 22.3 When Supabase is down

Honesty about the dependency: if Supabase is down, we are down. There is no meaningful multi-cloud story for a one-person operation, and pretending otherwise would add complexity that makes outages *more* likely.

What we do instead is make the outage survivable:

1. Kitchen and waiter surfaces keep working from cache (§12.2) — service continues.
2. A status page the restaurant can check, hosted separately from Supabase.
3. A prepared message to affected tenants; the alert fires before they call.
4. The fallback is paper, and it always was. Staff are told this during onboarding rather than discovering it mid-service — a restaurant that has been told "if this ever goes down, take orders on paper and enter them after" handles an outage calmly.

### 22.4 Backup and restore

The Supabase free tier has **no automated backups and no point-in-time recovery** — PITR is not even available as a paid add-on below Pro. A dropped table with no backup would end the business.

This does **not** mean paying for Pro before there is revenue. `pg_dump` works on every plan, and Supabase explicitly directs free-tier projects to export their own data. A self-managed dump schedule closes the gap for ₹0.

**Backup strategy, free tier (build and pilot):**

- **Hourly** `pg_dump` to Cloudflare R2 via a scheduled job. The database is a few MB at this scale — a restaurant generates roughly 750 order rows a day — so hourly is cheap and the R2 free tier absorbs it.
- Dump **before every migration**, without exception.
- Retention: 24 hourly, 14 daily, 6 monthly.
- Recovery point objective: **1 hour**. Recovery time objective: however long a restore takes, measured and written down.

An hour of lost orders during service is genuinely bad but recoverable: the physical cash is in the drawer, issued invoices are on paper, and staff remember the last hour. A *day* of loss is not recoverable, which is why nightly-only dumps are insufficient once real money flows.

**When Pro becomes justified.** Not on a schedule — on a trigger:

| Trigger | Why it forces the upgrade |
|---|---|
| **3+ paying restaurants** | An hour of loss now spans multiple businesses simultaneously, and hand-reconstruction stops being feasible |
| Any tenant filing GST from our invoice data | A restore that breaks invoice gaplessness becomes a compliance defect, not an inconvenience |
| 500 MB database approached | Free-tier hard limit |
| 500 MB shared RAM causing latency | Free-tier compute becomes the bottleneck under concurrent load |
| 200 concurrent realtime connections approached | ~33 restaurants at 6 connections each |

Whichever fires first. At ₹499/restaurant, three customers is ₹1,497/month against roughly ₹2,500 for Pro — still a subsidy, but a defensible one against the cost of losing a paying customer's tax records. Before that point, hourly dumps plus honesty with the pilot restaurant is the correct engineering trade, not a corner cut.

**Regardless of plan:**

- A dump to **independent storage** (Cloudflare R2), because a backup living only inside the provider you are backing up against is not a backup.
- **A restore rehearsal every quarter**, into a scratch project, timed and written down. An untested backup is a belief, not a capability.
- Per-tenant export on demand — for offboarding, and because "can I have my data" deserves a yes.

### 22.5 Free-tier project budget

Free allows **2 projects**. Three environments are still achievable:

| Environment | Where | Cost |
|---|---|---|
| **dev** | Local Supabase via Docker (`supabase start`) | ₹0, does not count against the limit |
| **staging** | Free project #1 | ₹0 |
| **prod** | Free project #2 | ₹0 |

One caveat: **free projects pause after a week without database activity.** A live restaurant clears that threshold easily — a few queries a day is enough. Staging will not, so it needs either a trivial keepalive ping or an accepted un-pause step before each release.

### 22.5 Support reality

Slow support during service hours is a top churn driver, and one person cannot offer 24/7 response. So the design substitutes for support wherever possible:

- Self-evident failure states — "Kitchen printer offline, 3 jobs pending" resolves itself without a call.
- Pre-emptive contact from health signals (§21.4).
- Published support hours that match reality, rather than a promise that will be broken.
- Onboarding that includes the paper fallback, so the worst case is inconvenience rather than panic.

---

## 23. Deployment and cost model

### 23.1 Topology

```
                    Cloudflare (DNS + CDN + Turnstile)
                                 │
              ┌──────────────────┼──────────────────┐
              ▼                  ▼                  ▼
      Cloudflare Pages    Cloudflare Pages    Cloudflare Pages
      customer app        staff app           admin app
      (PWA, ~QR entry)    (KDS/waiter/cash)   (menu/reports)
              └──────────────────┼──────────────────┘
                                 ▼
                      ┌────────────────────────┐
                      │       Supabase         │
                      │  Postgres + RLS        │
                      │  Auth (anon + staff)   │
                      │  Realtime (broadcast)  │
                      │  Storage (menu images) │
                      │  Edge Functions        │
                      │    · provisioning ★    │
                      │    · QR PDF generation │
                      │    · scheduled cleanup │
                      └────────────────────────┘
                                 │
                      ┌──────────┴──────────┐
                      ▼                     ▼
              Cloudflare R2           Sentry
              (nightly dumps)         (errors)

★ the only holder of service_role
```

Three separate bundles rather than one, so a customer's phone never downloads the admin app, and so the KDS can be cached aggressively and independently.

### 23.2 Cost per tenant

Infrastructure spend follows revenue. It does not precede it.

**Stage 1 — build and pilot (0–2 restaurants): ₹100/month**

```
  Supabase Free                       ₹0     2 projects; dev runs locally in Docker
  Cloudflare (Pages, R2, Turnstile)   ₹0     free tiers
  Sentry                              ₹0     free tier
  Domain                            ~₹100/mo
                                    ─────────
                                     ≈ ₹100/mo   ← the entire build costs this

  What free actually gives us
    200 concurrent realtime  ÷ 6/restaurant  ≈  33 restaurants
    500 MB database          ≈ years of data at this scale
     50,000 MAU              ≈ 11 restaurants at 150 covers/day
      5 GB egress            plenty — images are cached at Cloudflare

  What free does NOT give us
    No automated backup, no PITR  →  hourly self-managed pg_dump (§22.4)
    500 MB shared RAM             →  fine at this scale, not at 40 tenants
```

**Stage 2 — Pro, once a trigger from [§22.4](#224-backup-and-restore) fires**

```
  Supabase Pro                      $25/mo   ≈ ₹2,500 (incl. FX and tax)
  Domain                            ~₹100/mo
                                    ─────────
                                     ≈ ₹2,600/mo

  BINDING CONSTRAINT: realtime connections
    500 included ÷ 6  ≈  83 restaurants per project
    beyond that: $10 per 1,000 connections ≈ ₹150 per ~166 restaurants
```

**Where the money lands, at ₹499/restaurant/month**

| Restaurants | Revenue | Infra | Cost/restaurant | Margin |
|---:|---:|---:|---:|---:|
| 1 (pilot) | ₹499 | ₹100 (free) | ₹100 | 80% |
| 3 | ₹1,497 | ₹2,600 (Pro) | ₹867 | **−74%** |
| 5 | ₹2,495 | ₹2,600 | ₹520 | −4% |
| 10 | ₹4,990 | ₹2,600 | ₹260 | 48% |
| 20 | ₹9,980 | ₹2,600 | ₹130 | 74% |
| 40 | ₹19,960 | ₹2,600 | ₹65 | **87%** |

The upgrade to Pro at three customers is deliberately taken **at negative margin**. It is not an efficiency decision — it buys backup guarantees at the point where a data loss would span several paying businesses and destroy the reputation the whole plan depends on. Breakeven arrives around the fifth customer, and margin is healthy from ten.

The customer-polls decision ([§10.2](#102-the-fix-customers-poll-staff-subscribe)) is what makes the later rows work. At 26 connections per restaurant, free tier holds **7** restaurants instead of 33 and Pro holds 19 instead of 83 — one architectural choice moving the ceiling by roughly 4×, and the difference between piloting for free and paying from day one.

Sub-₹500/month is defensible against competitors at ₹1,000–1,800. But **we should not win on price alone.** A restaurant whose system fails on a Saturday night loses more in one evening than a year of subscription savings. Price gets the meeting; reliability keeps the account.

### 23.3 Scaling triggers

Nothing is built before its trigger fires:

| Trigger | Response |
|---|---|
| >70 restaurants on a project | Second Supabase project; shard by tenant |
| Realtime cost exceeds a DB upgrade | Reconsider transport |
| A single tenant >20% of load | Dedicated project for them |
| p95 `place_order` >500ms | Profile; likely an index |
| Any tenant approaches ₹5 cr turnover | They have outgrown us — say so honestly |

---

## 24. Device and performance budget

### 24.1 The real device

Not a flagship on office Wi-Fi. A three-year-old ₹9,000 Android, 3GB RAM, on congested 4G or 3G, in a basement restaurant with one bar of signal, on a battery at 12%.

**On that device, a heavy bundle is not slow — it is broken.** A customer who waits eight seconds for a menu puts the phone down and waves at a waiter, and the restaurant concludes the system does not work.

### 24.2 Budget

| Metric | Budget | Enforcement |
|---|---|---|
| Customer app JS (gzipped) | **< 100 KB** | CI fails the build over budget |
| Customer app CSS | < 15 KB | CI |
| First Contentful Paint | < 1.8s on Slow 4G, mid-tier device | Lighthouse CI |
| Time to Interactive | < 3.0s, same conditions | Lighthouse CI |
| Menu image | < 40 KB, WebP, lazy, explicit dimensions | Re-encoded on upload |
| Staff app JS | < 250 KB | Installed once, cached, less critical |
| Runtime memory | < 100 MB | KDS runs for 14 hours without reload |

### 24.3 Consequences

- **No component library.** MUI or similar would exceed the entire customer budget on its own. Hand-written CSS, system font stack, no icon font — inline SVG for the handful of icons needed.
- **No client-side router on the customer app.** It is three views; conditional rendering is enough.
- No date library, no lodash, no state-management library on the customer surface. `useState` and context cover it.
- Menu images lazy-loaded below the fold, with dimensions set to prevent layout shift.
- The **staff app is a different trade**: installed once as a PWA, cached, used for hours. It may spend bytes on offline machinery (IndexedDB, outbox) that the customer app must not.
- The KDS must survive a 14-hour shift without a reload — no listener leaks, no unbounded arrays, and completed tickets evicted from memory.

### 24.4 Accessibility

Not decoration; the KDS is read across a hot, steamy kitchen at three metres.

- KDS: large type, high contrast, no information conveyed by colour alone — status carries a text label and a shape as well as a colour.
- Colour-blind-safe status palette; red/green alone is the most common mistake and the most common colour deficiency.
- Customer app: minimum 16px body text (also prevents iOS zoom-on-focus), 44px touch targets, labelled form controls.
- Full keyboard operation on admin screens.
- Semantic HTML and correct heading order — it costs nothing and screen-reader users exist among restaurant staff too.

---

## 25. Threat model and abuse catalogue

The standard to meet: **an engineer who reads our shipped bundle, extracts the anon key, and spends a weekend attacking us should get nowhere.** And a customer, waiter or cashier with no technical skill should not be able to break the system by accident or by trying.

Every row below is `attack → mechanism → test ID`. A threat with no mechanism is a bug; a mechanism with no test is a hope.

### T1 — Anonymous attacker holding the anon key

They have it. It is in the bundle. Assume a scripted, persistent adversary with a direct PostgREST client.

| # | Attack | Mechanism | Test |
|---|---|---|---|
| T1.1 | `SELECT * FROM orders` across all tenants | RLS enabled **and forced** on every table; policies key on `auth_tenant_id()` | S-01 |
| T1.2 | Find a table where RLS was never enabled | CI assertion: zero tables in `public` without RLS; release-blocking | S-02 |
| T1.3 | Read through a view that bypasses RLS | Every view `WITH (security_invoker = true)`; CI assertion | S-03 |
| T1.4 | Call a `SECURITY DEFINER` function with a hostile `search_path` | Every such function pins `SET search_path = public, pg_temp` | S-04 |
| T1.5 | Insert directly into `order_items` with a chosen price | **No INSERT grant exists** for `anon`/`authenticated` (§7.2) | S-05 |
| T1.6 | Pass `tenant_id` to an RPC to act as another tenant | No RPC accepts a tenant parameter; derived from JWT only | S-06 |
| T1.7 | Enumerate tenants via signup or subdomain probing | Uniform responses; no existence oracle; rate-limited | S-07 |
| T1.8 | List a storage bucket | Buckets private; policies path-scope by `tenant_id` | S-08 |
| T1.9 | Subscribe to another tenant's realtime channel | Authorization policies on `realtime.messages`, channel names tenant-scoped | S-09 |
| T1.10 | Infer row counts from sequences | Sequence `USAGE` not granted; UUID PKs, no serial IDs exposed | S-10 |
| T1.11 | Call an internal helper function directly | `EXECUTE` revoked from `PUBLIC`, granted per-function | S-11 |

### T2 — Money-path tampering

The highest-value target. Everything here must fail closed.

| # | Attack | Mechanism | Test |
|---|---|---|---|
| T2.1 | Send `unit_price = 100` for a ₹450 pizza | **No price parameter exists.** Price read from `menu_items` inside `place_order()` | M-01 |
| T2.2 | `qty = -5` to create a negative line | `CHECK (qty BETWEEN 1 AND 99)` plus RPC validation | M-02 |
| T2.3 | `qty = 2147483647` to overflow the total | Same bound; totals in `bigint` | M-03 |
| T2.4 | Send a computed `grand_total` | Totals computed in `issue_bill()`; no client-supplied amount is ever read | M-04 |
| T2.5 | Send a lower `tax_rate` | Resolved from outlet config + item tax class at placement | M-05 |
| T2.6 | Apply a 100% discount as a cashier | `discount_cap_percent` per role; reason mandatory; audited; surfaces in day-end | M-06 |
| T2.7 | Add items after the bill is computed, before issue | `SELECT … FOR UPDATE` on the session in both paths (§13.5) | M-07 |
| T2.8 | Double-tap to record a ₹882 payment twice | Idempotency key on `record_payment()` | M-08 |
| T2.9 | Record payments exceeding the total | `SUM(payments) <= grand_total` enforced in the RPC | M-09 |
| T2.10 | Void a settled bill to zero the day's sales | Admin only; invoice number retained; audited; appears in exceptions | M-10 |
| T2.11 | Order a variant of one item at another's price | Variant ownership validated against `menu_item_id` | M-11 |
| T2.12 | Attach a modifier from an unlinked group | Group membership validated against the item | M-12 |
| T2.13 | Order an 86'd or inactive item | Availability re-checked at placement; line rejected, order partial | M-13 |
| T2.14 | Exploit rounding across many small lines | Rounding once, at bill level, per §15.4 | M-14 |
| T2.15 | Edit a price, transact, revert | `audit_log` append-only records both edits with actor and timestamp | M-15 |

### T3 — QR and session abuse

| # | Attack | Mechanism | Test |
|---|---|---|---|
| T3.1 | Edit the URL to another table | Token is opaque and random; no table identifier in the URL | Q-01 |
| T3.2 | Brute-force or enumerate tokens | ≥128-bit CSPRNG, non-sequential; rate-limited lookup | Q-02 |
| T3.3 | Photograph the QR, order from home | Session requires staff approval; table must be free; TTL | Q-03 |
| T3.4 | **Reuse a still-valid JWT after the session closed** | **Every RPC re-reads the session row and re-checks status and expiry** — not only at mint time. 15-min access tokens | Q-04 |
| T3.5 | Replay `request_session` on all 30 tables | Partial unique index (one live session per table) + per-IP rate limit + Turnstile | Q-05 |
| T3.6 | Flood the kitchen with 500 orders | Per-session order rate limits; staff can freeze a session | Q-06 |
| T3.7 | Brute-force the 4-digit fallback code | 5 attempts then lockout; scoped to one outlet; valid only while the table is free | Q-07 |
| T3.8 | Swap QR cards between tables | Table label printed in human-readable text beside the QR — mismatch is visible to the customer | Q-08 |
| T3.9 | Guess another session's ID to read its orders | RLS restricts customers to `session_id = auth_session_id()`; UUIDs | Q-09 |
| T3.10 | Keep a session alive indefinitely | Hard `expires_at`; staff can expire; closing the bill terminates it | Q-10 |

### T4 — Insider and staff abuse

The realistic threat. Most restaurant losses are internal, and software that ignores this is naive.

| # | Attack | Mechanism | Test |
|---|---|---|---|
| T4.1 | Close a session "paid cash", pocket the cash | Day-end cash-expected vs counted; every settlement carries `received_by` | I-01 |
| T4.2 | Apply discounts to friends' bills | Role cap, mandatory reason, per-staff attribution in the exceptions block | I-02 |
| T4.3 | Delete orders to hide shrinkage | **No DELETE grant to anyone.** Void-with-reason only | I-03 |
| T4.4 | Edit the audit log | Append-only: no UPDATE, no DELETE grant, even for `owner` | I-04 |
| T4.5 | Cancel items after serving them, keeping the cash | Post-`ready` cancellation is a void, reason required, in the day-end exceptions | I-05 |
| T4.6 | Ex-employee keeps ordering after dismissal | Deactivation revokes refresh tokens; RPCs check live `staff.active`, not the claim | I-06 |
| T4.7 | Shared staff login makes attribution meaningless | Per-staff accounts with PIN on shared terminals; PIN re-prompt for privileged actions | I-07 |
| T4.8 | Cashier voids a bill and re-bills lower | Voids retain the invoice number and appear in exceptions with actor and reason | I-08 |
| T4.9 | Owner deletes payment history before a tax query | Not permitted to anyone, by grant (§3.2) | I-09 |
| T4.10 | Backdate an order by changing the tablet clock | All timestamps `now()` server-side; client clocks never trusted | I-10 |

### T5 — Cross-tenant isolation

| # | Attack | Mechanism | Test |
|---|---|---|---|
| T5.1 | Write with a forged `tenant_id` | Derived from JWT; `WITH CHECK` on every policy; no RPC parameter | X-01 |
| T5.2 | Reference another tenant's `menu_item` from an order line | **Composite FK `(tenant_id, id)`** makes it unrepresentable (§4.3) | X-02 |
| T5.3 | Read another tenant's data with a stale JWT after reassignment | Short TTL; live checks on sensitive paths; refresh revocation | X-03 |
| T5.4 | Guess another tenant's storage object path | Private bucket, tenant-prefixed paths, RLS on `storage.objects` | X-04 |
| T5.5 | Cross-tenant leak through a reporting view | `security_invoker` on all views (T1.3) | X-05 |
| T5.6 | Staff of outlet A read outlet B of the same tenant | Policies scope on `outlet_id` as well as `tenant_id` | X-06 |

### T6 — Cost and availability attacks

Specific to this stack, easy to overlook, and capable of ending the business without breaching anything.

| # | Attack | Mechanism | Test |
|---|---|---|---|
| T6.1 | **Script anonymous sign-ins to inflate MAU billing** | Turnstile on `request_session`; per-IP rate limits; unapproved sessions and their anon users purged hourly; **usage alerts at 70%** | C-01 |
| T6.2 | Open 500 realtime connections, starving real tenants | Per-tenant connection caps; staff-only channels; customers poll (§10.2) | C-02 |
| T6.3 | Hammer menu images to exhaust egress | Cloudflare caches images; Supabase egress is not on the hot path | C-03 |
| T6.4 | Expensive query loop to burn database CPU | Statement timeout; indexes on every policy predicate; pagination caps | C-04 |
| T6.5 | Fill storage with junk uploads | Admin-only upload, size cap, MIME sniffing, per-tenant quota | C-05 |

T6.1 deserves emphasis: it does not steal data or money. It sends **us** a bill we cannot pay, and it is the cheapest attack on this list to execute.

### T7 — Web layer

| # | Attack | Mechanism | Test |
|---|---|---|---|
| T7.1 | Stored XSS via an item name or order note rendered on the KDS | React escaping; **no `dangerouslySetInnerHTML` anywhere**; CI grep | W-01 |
| T7.2 | **ESC/POS control bytes in an order note reaching the printer** | Control-byte stripping and codepage whitelisting before the command stream (§17.3) | W-02 |
| T7.3 | CSV formula injection in an export | Cells starting `= + - @` prefixed with an apostrophe (§18.3) | W-03 |
| T7.4 | SVG upload as a script container | SVG rejected; images re-encoded to WebP server-side | W-04 |
| T7.5 | Oversized or wrong-type upload | Size cap, MIME sniffing by content not extension | W-05 |
| T7.6 | Clickjacking the admin app | `frame-ancestors 'none'`, `X-Frame-Options: DENY` | W-06 |
| T7.7 | Injecting a script through a third-party dependency | Strict CSP, no inline scripts, SRI, lockfile, minimal dependencies (§24.3) | W-07 |
| T7.8 | **`service_role` key extracted from a bundle** | Never referenced in client code; **CI greps built assets and fails the build** | W-08 |
| T7.9 | SQL injection via dynamic SQL inside a definer function | No dynamic SQL; parameterised throughout; `format(%I,%L)` if ever unavoidable | W-09 |
| T7.10 | Open redirect on the QR landing route | No redirect parameter accepted | W-10 |
| T7.11 | Token leaked through the `Referer` header | `Referrer-Policy: no-referrer`; token exchanged for a session immediately and never re-sent | W-11 |

### T8 — Ordinary-human breakage

Not malicious. Far more frequent. Covered in the edge-case catalogue (§26).

### T9 — Data lifecycle

| # | Risk | Mechanism |
|---|---|---|
| T9.1 | Accidental table drop with no PITR | Pro plan with PITR; free tier explicitly insufficient (§22.4) |
| T9.2 | Provider-side data loss | Nightly logical dump to Cloudflare R2 |
| T9.3 | A backup that has never been restored | Quarterly restore rehearsal, timed and recorded |
| T9.4 | Tenant offboarding | Self-serve export; 90-day retention then deletion |
| T9.5 | Indefinite retention of stale data | Anonymous auth users purged; order data retained 8 years for tax, then purged |

### T10 — Operational failure

| # | Risk | Mechanism |
|---|---|---|
| T10.1 | A migration breaks every tenant simultaneously | Expand/contract only; staging rehearsal; deploys outside service hours (§22.2) |
| T10.2 | Supabase outage | Degraded modes; status page; pre-announced paper fallback (§22.3) |
| T10.3 | Suspension fires mid-service | Never during `service_hours`; billing never disabled (§21.3) |
| T10.4 | Silent error accumulation | Sentry, RPC failure alerting, tenant health signals |
| T10.5 | Solo maintainer unavailable | Documented runbook; published support hours; failures visible and locally recoverable |

---

## 26. Edge-case catalogue

Format: **scenario → expected behaviour → enforcing mechanism.** These are the cases that break systems in practice, and each has a named owner in the design.

### 26.1 Session and QR

| Scenario | Expected | Mechanism |
|---|---|---|
| Two people at a table scan simultaneously | One session; the second joins it | Partial unique index (§6.2) |
| Customer scans a table someone else is at | Joins the existing session (they are seated together) or staff rejects | Approval step |
| Customer scans, staff never approves | Request expires after 15 min; customer told to ask staff | `pending_approval_ttl_minutes` |
| Party leaves, new party sits, scans the same QR | Old session must be closed first; otherwise the new scan joins the old bill | Staff closes session → table `cleaning` → `available` |
| Staff forgets to close a session | TTL expires it; day-end lists unsettled sessions | `expires_at`, day-end report |
| Customer scans while the table is `disabled` | Clear refusal, no session created | `request_session` guard |
| Session approved, then customer's phone dies | Session lives server-side; they rescan and rejoin | Session is server state |
| Customer closes the browser mid-meal | Rescan resumes the same session | Token exchange rejoins |
| QR sticker swapped between two tables | Human-readable label mismatch is visible | §8.8 |
| Token compromised | Rotate that one table; reprint one card | `rotate_table_token()` |

### 26.2 Ordering

| Scenario | Expected | Mechanism |
|---|---|---|
| Double-tap Place Order | Exactly one order | Idempotency key (§12.3) |
| Back button after placing | Status screen, never a resubmittable form | Order is server state |
| Refresh mid-cart | Cart survives | `localStorage` keyed by session |
| Item 86'd while in a cart | That line rejected, rest accepted, customer told | Partial-success RPC (§12.5) |
| Price changed while a cart is open | Server price wins; material change confirmed with the customer | Price resolved at placement |
| Item deleted while in a cart | Line rejected with a clear reason | Availability check |
| Same item ordered twice in one cart | Merges to ×2 | Signature merge (§13.1) |
| Same item, one with "no onion" | Two lines — different products to the kitchen | Signature includes note and modifiers |
| Same item ordered 20 minutes apart | Two lines on the KDS, merged on the bill | No cross-order merge |
| Customer cancels while the kitchen is acknowledging | Whoever commits first wins; loser sees reality | `FOR UPDATE` + version |
| Variant-bearing item ordered with no variant | Rejected | Constraint + RPC validation |
| Required modifier group not satisfied | Rejected with the specific group named | `min_select` validation |
| Order placed as the bill is generated | One wins atomically; no free food | Session row lock (§13.5) |
| 50-item order from a large party | Accepted; capped at 50 lines | Rate limits (§13.6) |

### 26.3 Kitchen

| Scenario | Expected | Mechanism |
|---|---|---|
| **Kitchen tablet sleeps; order unseen** | Escalation fires; waiter and owner alerted | Wake Lock + heartbeat + escalation (§11) |
| **KDS tab backgrounded and throttled** | Detected on return; full refetch | Page Visibility API |
| **WebSocket dies silently** | Falls back to polling after 30s; "OFFLINE" banner | §11.3 |
| Two cooks tap Ready at once | One wins; the other's screen refreshes silently | Optimistic version (§13.3) |
| Kitchen marks an item unavailable mid-preparation | Item → `unavailable`, off the bill, customer notified, auto-86'd | `mark_item_unavailable` |
| Kitchen tablet replaced mid-service | New device picks up all open tickets | Server state + heartbeat |
| Order spans three stations | Three tickets; order ready only when all are | Fan-out (§13.4) |
| Item has no station mapping | Falls back to the default station, never disappears | Default station |
| KDS open 14 hours | No leak, no reload needed | Memory budget (§24.2) |
| Printer offline (V1.1) | Visible pending-job count; KDS unaffected | `print_jobs` status |

### 26.4 Billing and payment

| Scenario | Expected | Mechanism |
|---|---|---|
| Customer orders after requesting the bill | Allowed pre-issue, audited; blocked post-issue | Session transitions (§6.2) |
| Bill issued, customer wants one more chai | New bill on the same session | Bills are per session, N allowed |
| Walkout without paying | Staff voids with reason; appears in exceptions | `void_bill` |
| Cashier records the wrong amount | Reverse with reason; never deleted | Payment reversal |
| Split three ways, ₹1,240 total | 414 / 413 / 413; remainder to the first | By-head split (§14.4) |
| Split by item, one item unassigned | Issue blocked until every item is on exactly one bill | `bill_lines` constraint |
| Two cashiers issue invoices simultaneously | Different numbers, no gap | Row-locked sequence (§15.5) |
| Bill issued 00:30, business day is the previous day | Lands in the correct business day and FY | `business_day_start` (§18.2) |
| Financial year rolls over at 1 April | Counter restarts at 1 for the new FY | Composite key on `fy` |
| Bill voided | Number retained, marked void, never reused | §15.5 |
| Sealed bottle sold as takeaway | Goods rate, not restaurant service rate | `tax_class` + `order_type` (§15.3) |
| Composition-scheme restaurant | "Bill of Supply", no tax collected | `gst_mode` (§15.2) |
| GSTIN not configured | First bill blocked with a clear message | Blocking config (§15.7) |
| Staff try to add a service charge | Impossible — the field does not exist | §15.6 |

### 26.5 Time, data and scale

| Scenario | Expected | Mechanism |
|---|---|---|
| Restaurant closes at 1am | One business day, not two | §18.2 |
| Tablet clock is wrong by two hours | No effect on any record | Server `now()` only |
| DST or timezone change | Handled by IANA zone data | `timestamptz` + IANA |
| Admin deletes a table with a live session | Blocked with an explanation | FK + guard |
| Admin creates a duplicate table label | Blocked | `UNIQUE (tenant_id, outlet_id, label)` |
| Menu item deleted after being sold | Historical bills unchanged | `name_snapshot` (§4.3) |
| Price changed after an order was placed | That order unchanged | `unit_price_paise` snapshot |
| 5,000-item menu | Paginated, searched server-side, categories lazy | Indexes + pagination |
| 100 simultaneous orders | Fine; the bottleneck would be realtime, and staff channels are few | §10.2 |
| Emoji or Devanagari in an item name | Renders in UI; KOT falls back to base locale if the codepage cannot encode it | §17.4 |
| Very long item name | Wraps on the KOT, truncates with ellipsis in the UI | §17.4 |
| 2G connection | Menu loads under budget; ordering queues visibly | §24.2 |

---

## 27. Test plan

Every mechanism above has a test. The abuse suite is the part that matters most: it attempts each attack and asserts it fails.

### 27.1 Layers

| Layer | Tool | Scope |
|---|---|---|
| Database logic | **pgTAP** | RPC guards, constraints, state transitions, sequences |
| Isolation | pgTAP + a raw PostgREST client | RLS, grants, cross-tenant |
| **Abuse suite** | Scripted client with only the anon key | Every T1–T7 attack |
| Pure logic | Vitest | Tax, rounding, splits, merge signatures |
| Component | Vitest + Testing Library | Cart, KDS ticket, bill |
| E2E | Playwright | Full journeys, multi-role, offline |
| Performance | Lighthouse CI | Budgets from §24.2 |
| Static | ESLint, `tsc`, CI greps | Bundle secrets, `dangerouslySetInnerHTML` |

### 27.2 Fixture

Two tenants, deliberately similar so that a leak is visible:

```
 Tenant A "Sharma Restaurant"      Tenant B "Coastal Kitchen"
   outlet A1                         outlet B1
     tables 1..10                      tables 1..10        ← same labels on purpose
     menu: 40 items, variants,         menu: 30 items
           modifiers, 86'd item
     staff: owner, admin, cashier,     staff: owner, cashier
            waiter, kitchen
     sessions: active, bill_requested,
               closed, expired
```

Identical table labels and overlapping staff roles across tenants mean any isolation bug produces a visible cross-match rather than a silent pass.

### 27.3 The isolation and abuse suite

Non-negotiable. Runs on every commit and blocks release.

**Structural assertions** (fail the build):

```sql
-- S-02: every public table has RLS enabled and forced
SELECT is_empty($$
  SELECT tablename FROM pg_tables t
   WHERE schemaname = 'public'
     AND NOT EXISTS (SELECT 1 FROM pg_class c
                      WHERE c.relname = t.tablename
                        AND c.relrowsecurity AND c.relforcerowsecurity)
$$, 'every public table has RLS enabled and forced');

-- S-03: no view bypasses RLS
SELECT is_empty($$
  SELECT viewname FROM pg_views
   WHERE schemaname = 'public'
     AND NOT COALESCE((SELECT reloptions::text LIKE '%security_invoker=true%'
                         FROM pg_class WHERE relname = viewname), false)
$$, 'every view is security_invoker');

-- S-04: every SECURITY DEFINER function pins search_path
SELECT is_empty($$
  SELECT proname FROM pg_proc
   WHERE prosecdef AND pronamespace = 'public'::regnamespace
     AND NOT (COALESCE(proconfig,'{}') && ARRAY['search_path=public, pg_temp'])
$$, 'every definer function pins search_path');

-- S-05: clients hold no write grants on money tables
SELECT is_empty($$
  SELECT table_name, privilege_type FROM information_schema.role_table_grants
   WHERE grantee IN ('anon','authenticated')
     AND privilege_type IN ('INSERT','UPDATE','DELETE')
     AND table_name IN ('orders','order_items','bills','payments','audit_log')
$$, 'no client write grants on money tables');
```

**Behavioural attacks** — each connects as the attacker and asserts failure:

| ID | Attempt | Assert |
|---|---|---|
| M-01 | `place_order` with a price field injected into the payload | Price ignored; line billed at menu price |
| M-02 | `place_order` with `qty = -5` | Rejected |
| M-03 | `place_order` with `qty = 2^31-1` | Rejected |
| M-07 | Interleave `place_order` and `issue_bill` concurrently | Bill total includes the item, or the order is rejected — never a free item |
| M-09 | `record_payment` exceeding the total | Rejected |
| Q-04 | Reuse a valid JWT after `close_session` | `session_not_active` |
| Q-05 | `request_session` on 30 tables from one IP | Rate-limited before completion |
| X-01 | Insert with a forged `tenant_id` | Rejected |
| X-02 | Order line referencing tenant B's menu item as tenant A | FK violation |
| S-01 | Tenant A's cashier selects tenant B's orders | Zero rows |
| S-09 | Subscribe to tenant B's KDS channel as tenant A | Subscription denied |
| I-03 | `DELETE FROM orders` as owner | Permission denied |
| I-04 | `UPDATE audit_log` as owner | Permission denied |
| W-02 | Order note containing `\x1B` and `\x1D` bytes | Stripped before the print stream |
| W-08 | Grep built assets for the service-role JWT pattern | No match, build passes |

### 27.4 The test ID registry

**The threat tables in §25 are the authoritative test registry.** Every row there carries a test ID, and that ID is a commitment: a test with that name must exist and must assert the attack fails. The table above shows worked examples of the highest-value ones; it is a sample, not the whole suite.

| Family | Count | Domain | Location |
|---|---:|---|---|
| `S-nn` | 11 | Structural and RLS isolation | `tests/pgtap/security_*.sql` |
| `M-nn` | 15 | Money-path tampering | `tests/pgtap/money_*.sql` |
| `Q-nn` | 10 | QR and session abuse | `tests/abuse/session_*.ts` |
| `I-nn` | 10 | Insider and staff abuse | `tests/pgtap/insider_*.sql` |
| `X-nn` | 6 | Cross-tenant isolation | `tests/pgtap/tenancy_*.sql` |
| `C-nn` | 5 | Cost and availability | `tests/abuse/cost_*.ts` |
| `W-nn` | 11 | Web layer | `tests/abuse/web_*.ts` + CI static checks |
| | **68** | | |

CI enforces the commitment rather than trusting it — a threat cannot be quietly dropped by deleting its test:

```bash
# Extract every test ID declared in §25, assert an implementing test exists.
grep -oE '\b[SMQIXCW]-[0-9]{2}\b' ARCHITECTURE.md | sort -u > /tmp/declared.txt
grep -rhoE '\b[SMQIXCW]-[0-9]{2}\b' tests/ | sort -u > /tmp/implemented.txt
comm -23 /tmp/declared.txt /tmp/implemented.txt > /tmp/missing.txt
[ -s /tmp/missing.txt ] && { echo "FAIL: threats with no test:"; cat /tmp/missing.txt; exit 1; }
```

Each test is named with its ID so the mapping survives refactoring:

```sql
SELECT throws_ok(
  $$ SELECT place_order('[{"menu_item_id":"…","qty":-5}]'::jsonb, null, gen_random_uuid()) $$,
  'P0001',
  'M-02: negative quantity is rejected'
);
```

### 27.5 Business-rule tests

The ten rules from the original design, each with a direct test:

| Rule | Test |
|---|---|
| One active session per table | Concurrent `request_session` ×2 → one session |
| No order without an active session | `place_order` on requested/expired/closed → rejected |
| No order after bill requested | `place_order` post-issue → rejected |
| Cannot modify a served item | Cancel a served item as customer → rejected |
| Price edit does not change existing orders | Place, change price, issue → original price billed |
| Deleted item remains on historical bills | Place, delete item, reprint → name and price intact |
| Kitchen sees only pending orders | Completed tickets absent from the KDS query |
| Cashier sees only unpaid tables | Settled sessions absent from the cashier view |
| Admin cannot delete payment history | `DELETE FROM payments` → denied |
| Bill immutable after payment | Mutate an issued bill → rejected |

### 27.6 Calculation tests

Table-driven, because these are where a one-paisa error hides:

- 5% and 18% modes; CGST/SGST halves summing exactly to the total tax
- Composition mode: no tax collected, Bill of Supply wording
- Mixed tax classes on one bill (dine-in food + takeaway packaged good)
- Discount applied before tax, capped by role
- Round-off produced and signed correctly in both directions
- Three-way split summing exactly to the pre-split total, remainder placement
- Per-item split with tax apportioned so the parts reconcile
- 30-line bill: no accumulated per-line rounding drift
- Modifier prices included in the taxable base
- Invoice numbering: 100 concurrent issues → 100 unique, gapless numbers

### 27.7 E2E journeys

1. **Happy path** — scan → approve → order → acknowledge → ready → serve → bill → pay → close.
2. **Multi-device** — three phones on one session, all see the same running order.
3. **Multi-station** — one order fans into three tickets; order is ready only when all three are.
4. **Offline kitchen** — sever the network, cook from cache, acknowledge and mark ready, reconnect, verify replay.
5. **Offline customer** — cart survives, ordering blocked with a clear message, resumes on reconnect.
6. **KDS asleep** — background the tab past the threshold; assert escalation on waiter and admin.
7. **Split bill** — three-way split, three invoices, three settlements, session closes.
8. **Table merge** — two sessions merged, one bill, both QRs reach it.
9. **86 mid-order** — item marked unavailable while in a cart; partial order accepted.
10. **Day-end** — a scripted service; assert every figure in the day-end report.

---

## 28. Roadmap

Nothing is built before its trigger.

### V1 — the minimum that replaces the current process

QR ordering with staff-approved sessions · staff-entered and counter/parcel orders · screen KDS with acknowledgement, liveness and escalation · menu with variants, modifiers and 86'ing · bill with GST and cashier settlement · UPI QR · day-end report · admin for menu, tables, staff · multi-tenant from day one · offline KDS and waiter · CSV menu import.

**Done means:** one real restaurant runs a full dinner service on it without paper.

### V1.1 — after the first restaurants are live

| Item | Trigger |
|---|---|
| LAN thermal printing (KOT + receipt) | A restaurant that will not adopt a screen |
| AI menu extraction from a photo | Onboarding time is measurably losing deals |
| Hindi/Marathi menu content | A customer asks |
| Table merge/move/split | Observed on the floor |
| Item sales and hourly reports | Owners ask "what sells?" |

### V2 — only with paying customers asking

| Item | Trigger |
|---|---|
| Multi-outlet management | A tenant opens a second location |
| Payment gateway adapter | Customers genuinely want prepayment |
| Public API | A POS integration is requested |
| Room-service mode | A hotel asks |

### Deliberately never

Loyalty, CRM, marketing automation, inventory, payroll, accounting, delivery aggregator integration, restaurant ERP. These belong to other products. Adding them would make this one worse at the thing it is good at.

---

## 29. Architecture decision records

**ADR-001 — No backend server.**
*Context:* A conventional API tier means a runtime to deploy, patch, scale and monitor. *Decision:* Browser → Supabase directly. Business logic in Postgres functions; Edge Functions for the few privileged operations. *Consequences:* No server to operate, near-zero fixed cost, no deploy pipeline for a runtime. Logic lives in SQL, which is less familiar and harder to unit test — mitigated by pgTAP. *Alternatives:* Node/NestJS API (rejected: ops burden for one person), serverless-only (rejected: cold starts on the order path).

**ADR-002 — Writes go through `SECURITY DEFINER` RPCs, not table grants.**
*Context:* The anon key is public; RLS cannot practically validate prices, variant coherence, modifier rules and session liveness on every write. *Decision:* Revoke client write grants on business tables; all mutations through validated functions. *Consequences:* One auditable write surface; prices unforgeable; RLS becomes defense-in-depth. More SQL to write; every new write needs a function. *Alternatives:* RLS-only writes (rejected: one missing `WITH CHECK` clause is a breach), API tier (rejected per ADR-001).

**ADR-003 — Vite + React SPA, not Next.js.**
*Context:* Every surface is behind a QR or a login. *Decision:* Vite + React + TypeScript, three PWAs on Cloudflare Pages. *Consequences:* No SSR complexity, no platform gravity, free hosting, tight bundle control. No SEO — which we do not need. *Alternatives:* Next.js (rejected: SSR benefits do not apply), plain HTML/JS (rejected: the state machines in §6 make hand-rolled DOM updates unmaintainable — the number of states, not pages, drives this choice).

**ADR-004 — Cashier-recorded settlement, not a payment gateway.**
*Context:* Gateways add ~2% fees, KYC onboarding, settlement risk and PCI scope. Bank-to-bank UPI is zero-MDR. *Decision:* Record payment facts; render a UPI QR to the restaurant's own VPA. *Consequences:* Zero fees, no PCI scope, minutes to onboard, we never touch money. No programmatic confirmation — the cashier confirms visually, exactly as they do today. *Alternatives:* Razorpay (deferred behind the seam in §16.4).

**ADR-005 — Shared-schema multi-tenancy.**
*Context:* Hundreds of small tenants, one maintainer. *Decision:* One schema, `tenant_id` everywhere, RLS plus composite FKs. *Consequences:* One migration, one backup, one pool. Concentrated risk — mitigated by §27.3. *Alternatives:* Database-per-tenant (rejected: O(n) manual migrations), schema-per-tenant (rejected: same problem).

**ADR-006 — Broadcast for staff, polling for customers.**
*Context:* Realtime concurrent connections are the binding cost constraint; `postgres_changes` re-authorizes per subscriber. *Decision:* Staff on private broadcast channels; customer phones poll every 5s. *Consequences:* ~26 → ~6 connections per restaurant, roughly 4× the tenants per project; customer surface is simpler and self-healing. Up to 5s of customer-visible latency, which is imperceptible here. *Alternatives:* Realtime everywhere (rejected: ~19 tenants per project breaks the unit economics).

**ADR-007 — Screen KDS before printing.**
*Context:* Browsers cannot drive thermal printers; a bridge is real work. *Decision:* Screen-only V1; `print_jobs` modelled from day one; LAN ESC/POS bridge in V1.1. *Consequences:* Ships sooner, no schema change later, avoids Web Bluetooth entirely. Some kitchens will wait for V1.1. *Alternatives:* Bluetooth printing (rejected: unsupported on iOS, unreliable on Android).

**ADR-008 — `outlet` from day one.**
*Context:* V1 tenants have one location; some will open a second. *Decision:* Model `tenant → outlet → table` immediately. *Consequences:* One column and one join now; no migration of every table, FK and policy later. *Alternatives:* Add it when needed (rejected: a high-risk migration on a live shared-schema database, for a saving of one column).

**ADR-009 — No `service_charge` field exists.**
*Context:* The CCPA prohibits auto-added service charge; the Delhi High Court upheld this on 28 March 2025; enforcement has included mandated billing-software changes. *Decision:* Do not implement the field. Voluntary tips only, customer-initiated, defaulting to zero, outside the taxable base. *Consequences:* Our restaurants cannot commit this violation. A restaurant that wants to auto-add it is not a customer we can serve. *Alternatives:* Configurable with a default of off (rejected: the field's existence is the mechanism of the violation).

---

*End of document. Companion artefacts to follow: `SCHEMA.sql`, `RPC.sql`, `TESTS/`.*

