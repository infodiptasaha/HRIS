# Phase 1.1 — Tenant Isolation Architecture Proposal

## Decision: Physical Isolation (Database-per-Tenant)

This document justifies choosing **physical isolation** — a dedicated MongoDB
database per tenant, on a shared Atlas cluster — over **logical isolation**
(single shared database with a `tenantId` field on every document) for this
HRIS platform.

---

## 1. The Two Models

### Logical Isolation (Shared Database)

```
Atlas Cluster
└── hris_shared (one database)
    ├── employees      { tenantId: "acme", ... }
    │                  { tenantId: "globex", ... }
    ├── payroll_runs    { tenantId: "acme", ... }
    └── audit_logs      { tenantId: "acme", ... }
```

Every query must filter by `tenantId`. Isolation is **enforced entirely in
application code** — there is nothing at the storage layer stopping a query
from returning another tenant's documents.

### Physical Isolation (Database-per-Tenant) — CHOSEN

```
Atlas Cluster
├── platform_admin           (super admin + tenant registry)
├── tenant_acme_corp         (Acme's employees, payroll, audit logs)
├── tenant_globex_inc        (Globex's employees, payroll, audit logs)
└── tenant_initech_llc       (Initech's employees, payroll, audit logs)
```

Isolation is enforced **structurally**. A query against the wrong database
returns nothing — not "nothing because the filter excluded it," but
"nothing because the collection literally does not exist in that namespace."

---

## 2. Trade-off Matrix

| Dimension | Logical (Shared DB) | Physical (DB-per-Tenant) |
|---|---|---|
| **Compliance / SOC2 / ISO27001** | Hard to prove segregation to auditors; requires demonstrating every query path is filtered | Trivial to prove — show the database name, done |
| **GDPR Art. 17 (Right to Erasure)** | Requires a surgical `deleteMany({ tenantId })` across N collections, with risk of missing one | `db.dropDatabase()` — atomic, complete, auditable in one Atlas operation |
| **Data breach blast radius** | A single bad query, leaked index, or app-layer bug exposes *all* tenants | A compromised query/credential exposes at most *one* tenant's database |
| **Cross-tenant query risk (IDOR)** | High — every single query site is a potential leak if `tenantId` filter is forgotten | Near-zero — wrong tenant context simply resolves to wrong db handle, often a different connection scope entirely |
| **Noisy-neighbor isolation** | Poor — one tenant's payroll batch job can dominate shared collection I/O and index cache | Better — each db has independent working set; Atlas still shares cluster compute, but query patterns don't collide on the same indexes |
| **Per-tenant backup/restore** | Not possible natively; requires custom export logic filtering by `tenantId` | Native — Atlas continuous backups and PITR work per-database |
| **Per-tenant custom indexes/config** | All tenants share the same index set | Each tenant database can have tailored indexes if one customer has unusual scale/shape |
| **Operational complexity** | Low — one database to monitor, one connection | Higher — N databases to provision, monitor, and (eventually) shard across clusters at scale |
| **Atlas cost at small scale** | Lower — fewer storage/index overhead units | Slightly higher — per-database minimum overhead (indexes, WiredTiger metadata) multiplies with tenant count |
| **Atlas connection limits** | One connection pool serves all tenants — efficient | Same physical TCP connections via the driver, but `client.db(name)` is just a namespace switch — does NOT require a new connection per tenant (see §4) |
| **Migration/schema versioning** | One migration run touches all tenants at once | Migrations must be run per-database — more orchestration, but allows staged rollout per tenant |
| **"Database-per-tenant" ceiling** | N/A | MongoDB Atlas supports up to ~500–1000 databases per cluster comfortably on M10+; beyond that, tenants are sharded across multiple clusters (cluster-per-tenant-cohort) |

---

## 3. Why Physical Wins for This System

This is an **enterprise HRIS** handling PII, compensation data, and
government identifiers (SSNs, tax IDs, bank routing numbers — see Phase 5).
Three factors make physical isolation the correct default, not just a
preference:

1. **The compliance story is non-negotiable.** Enterprise HR buyers'
   security questionnaires routinely ask "is our data physically segregated
   from other customers' data?" With physical isolation the honest answer is
   yes, provable with a database name. With logical isolation the honest
   answer is "no, but we have application-layer controls" — a materially
   weaker answer that loses enterprise deals.

2. **GDPR/CCPA erasure requests become operationally trivial.** A company
   offboarding the platform, or exercising a deletion right, is handled with
   `db.dropDatabase()` against their tenant database — fully atomic, with an
   Atlas audit trail, and zero risk of a missed `tenantId` in some
   forgotten collection or analytics export.

3. **It eliminates an entire class of bugs.** Logical isolation's failure
   mode is "a developer forgot a `.find({ tenantId })` filter somewhere" —
   this is the single most common cause of real-world multi-tenant data
   breaches. Physical isolation makes that bug structurally impossible: the
   database handle itself is scoped, not a query predicate.

## 4. Addressing the Obvious Objection: Connection Exhaustion

The natural worry: "won't N tenant databases mean N times the connections,
exhausting Atlas's connection ceiling?"

**No.** A `MongoClient` instance maintains a connection pool to the
**cluster**, not to an individual database. Calling `client.db("tenant_a")`
vs `client.db("tenant_b")` on the *same* connected client is just changing
which namespace subsequent commands target — it does not open a new TCP
connection or do a new auth handshake. This is precisely what makes physical
isolation viable at scale on serverless: one singleton `MongoClient` per warm
Vercel instance, fanning out to however many tenant databases it touches
across requests, with the connection pool sized for *concurrent operations*
on that instance — not for tenant count. The actual implementation is in
[`src/lib/db/connection.ts`](../src/lib/db/connection.ts).

## 5. When This Would Flip

For full intellectual honesty: if this were a low-margin, high-volume B2C
product (millions of tiny "tenants," e.g. individual consumers) rather than
B2B enterprise HR, logical isolation would likely win — the per-database
overhead at that cardinality becomes real, and the compliance pressure from
individual consumers is lower than from enterprise procurement/security
teams. That is not this product's shape, so physical isolation stands as the
chosen architecture for all phases that follow.

## 6. Scaling Beyond One Cluster

As tenant count grows past what one Atlas cluster comfortably hosts
(rule of thumb: a few hundred databases per cluster before per-database
metadata overhead becomes material), the `tenants` registry collection
(§ Phase 1.3) carries a `databaseHost` field so new tenants can be
provisioned onto additional Atlas clusters/projects without any application
code changes — the registry is the single source of truth for "which
physical cluster + database does tenant X live in," resolved at request time
by the middleware in Phase 2.
