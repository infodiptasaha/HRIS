# HRIS Platform — Enterprise Multi-Tenant SaaS

A multi-tenant Human Resources Information System built on Next.js 14 (App
Router), TypeScript, MongoDB Atlas, and deployed on Vercel.

This repository is being built in five sequential phases. **This commit
covers Phases 1, 2, and 3: the database layer, tenant provisioning, Edge
Middleware, JWT auth, the three persona login routes, the full employee
data model, org chart traversal, and field-level RBAC.** Phases 4–5 (async
payroll, hardening/compliance) build on top of this foundation in
subsequent commits.

## Phase 1 — Database Setup & Connection Pooling

### What's implemented

| Component | File |
|---|---|
| Isolation strategy decision + trade-off analysis | [`docs/ARCHITECTURE_ISOLATION.md`](./docs/ARCHITECTURE_ISOLATION.md) |
| Cached MongoDB connection singleton (Vercel-serverless-safe) | [`src/lib/db/connection.ts`](./src/lib/db/connection.ts) |
| Platform registry schema + JSON Schema validator + indexes | [`src/lib/db/platform-schema.ts`](./src/lib/db/platform-schema.ts) |
| Tenant provisioning CLI | [`scripts/provision-tenant.ts`](./scripts/provision-tenant.ts) |
| Platform bootstrap CLI | [`scripts/seed-platform-admin.ts`](./scripts/seed-platform-admin.ts) |
| Tenant listing CLI | [`scripts/list-tenants.ts`](./scripts/list-tenants.ts) |
| DB health check endpoint | [`src/app/api/health/db/route.ts`](./src/app/api/health/db/route.ts) |

### Architecture decision: Physical Isolation (Database-per-Tenant)

Each tenant gets its own MongoDB database (`tenant_{slug}`) on a shared
Atlas cluster. The platform registry (`platform_admin.tenants`) maps a
tenant's subdomain to its physical database name. Full trade-off analysis
against the logical-isolation (shared DB + `tenantId` field) alternative is
in [`docs/ARCHITECTURE_ISOLATION.md`](./docs/ARCHITECTURE_ISOLATION.md).

### Connection pooling strategy

A single `MongoClient` is cached on `globalThis` per warm Vercel serverless
instance. `client.db(tenantDatabaseName)` switches the target *database*
without opening a new connection — this is what makes database-per-tenant
compatible with Atlas's connection ceiling. Full reasoning and tunable pool
parameters are documented inline in
[`src/lib/db/connection.ts`](./src/lib/db/connection.ts).

## Phase 2 — Gateway Middleware & Persona Logins

### What's implemented

| Component | File |
|---|---|
| Edge Middleware (subdomain parsing, JWT verify, header injection) | [`src/middleware.ts`](./src/middleware.ts) |
| JWT payload types (3 personas, discriminated union) | [`src/types/jwt.ts`](./src/types/jwt.ts) |
| JWT sign/verify (RS256 via `jose`, Edge + Node compatible) | [`src/lib/auth/jwt.ts`](./src/lib/auth/jwt.ts) |
| Password hashing | [`src/lib/auth/password.ts`](./src/lib/auth/password.ts) |
| HttpOnly cookie helpers | [`src/lib/auth/cookies.ts`](./src/lib/auth/cookies.ts) |
| Trusted-header request context for API routes | [`src/lib/auth/request-context.ts`](./src/lib/auth/request-context.ts) |
| Tenant slug → database resolution | [`src/lib/auth/tenant-resolution.ts`](./src/lib/auth/tenant-resolution.ts) |
| Super admin login | [`src/app/api/auth/super-admin/login/route.ts`](./src/app/api/auth/super-admin/login/route.ts) |
| Company owner login | [`src/app/api/auth/company/login/route.ts`](./src/app/api/auth/company/login/route.ts) |
| Employee login | [`src/app/api/auth/employee/login/route.ts`](./src/app/api/auth/employee/login/route.ts) |
| Logout | [`src/app/api/auth/logout/route.ts`](./src/app/api/auth/logout/route.ts) |
| Sample protected route (dynamic tenant DB targeting) | [`src/app/api/employees/route.ts`](./src/app/api/employees/route.ts) |

### How auth works, end to end

1. A request hits `acme-corp.yourhris.com/api/employees`.
2. `src/middleware.ts` parses the host → `tenantSlug = "acme-corp"`.
3. It reads the `hris_session` HttpOnly cookie, verifies the JWT signature
   (RS256, public key only) via `jose` — works identically on the Edge
   runtime middleware uses and the Node runtime login routes use.
4. It checks the token's `tenantSlug` claim against the subdomain. **A
   valid, correctly-signed token for a different tenant is rejected here**
   — this is the structural defense against cross-tenant token replay.
5. On success, middleware strips any client-supplied `x-tenant-id` /
   `x-user-id` / `x-user-role` headers and sets its own verified values.
6. The route handler calls `getTenantRequestContext()` to read those
   headers, then `getTenantDb(context.tenantId)` to get a `Db` handle
   scoped to exactly that tenant's physical database — equivalent to
   `client.db(req.headers.get('x-tenant-id'))`, with a fail-loud check
   instead of silently proceeding on a missing header.

### Generating JWT signing keys

```bash
openssl genrsa -out private.pem 4096
openssl rsa -in private.pem -pubout -out public.pem
```

Paste the full PEM contents (including `BEGIN`/`END` lines) into
`JWT_PRIVATE_KEY` / `JWT_PUBLIC_KEY` in `.env.local`, replacing real
newlines with the literal two characters `\n` — see `.env.example` for the
exact format. **Never commit `private.pem` or paste its contents anywhere
other than `.env.local` / Vercel's encrypted environment variables.**

## Phase 3 — Core HR & Document Workflows

### What's implemented

| Component | File |
|---|---|
| Full employee schema (embedded comp history + leave accruals) | [`src/lib/db/employee-schema.ts`](./src/lib/db/employee-schema.ts) |
| Org chart traversal (`$graphLookup`, upward + downward) | [`src/app/api/org-chart/route.ts`](./src/app/api/org-chart/route.ts) |
| Field-level RBAC / ABAC engine | [`src/lib/rbac/field-level-security.ts`](./src/lib/rbac/field-level-security.ts) |
| Employee directory (RBAC-projected) | [`src/app/api/employees/route.ts`](./src/app/api/employees/route.ts) |
| Single employee detail (RBAC-gated sensitive fields) | [`src/app/api/employees/[employeeId]/route.ts`](./src/app/api/employees/%5BemployeeId%5D/route.ts) |
| Tenant sample-data seeder | [`scripts/seed-tenant.ts`](./scripts/seed-tenant.ts) |

### Document modeling: embedding over referencing

`compensationHistory` and `leaveAccrualHistory` are embedded arrays inside
the employee document, not separate collections joined via `$lookup`. Both
are bounded, almost-always read together with the employee record, and
benefit from atomic single-document updates (a raise updates
`currentCompensation` and pushes to `compensationHistory` in one write,
so they can never go out of sync). Full reasoning in the file header of
[`src/lib/db/employee-schema.ts`](./src/lib/db/employee-schema.ts).

### Org chart via `$graphLookup`

```
GET /api/org-chart?rootEmployeeId=EMP-00001&direction=downward
GET /api/org-chart?rootEmployeeId=EMP-00002&direction=upward
```

A single aggregation pipeline stage recursively walks `managerId` links —
downward to find all transitive reports, upward to find the full
management chain — instead of N application-layer round-trips per org
level. `maxDepth: 20` bounds traversal as a safety net against accidental
cycles in the data.

### Field-level RBAC: the "regional HR admin vs. executive salary" rule

The authorization decision is made **before** the MongoDB query runs, via
a computed `projection` — unauthorized sensitive fields (compensation,
government ID, date of birth, address) are never fetched from the
database at all, not fetched-then-hidden in the API response. Rules:

- `company_owner` sees everything in their tenant.
- `hr_admin` sees compensation only for employees in their **own
  department** — an Engineering-scoped HR admin cannot see a Sales
  employee's salary even though both live in the same `employees`
  collection.
- `manager` sees compensation only for their **direct reports** (not
  transitive/skip-level reports).
- `employee` sees only their **own** compensation.
- A `sensitiveFieldsRestricted` flag (set for conflict-of-interest cases)
  overrides any role-based grant above.

Full rule implementation: [`src/lib/rbac/field-level-security.ts`](./src/lib/rbac/field-level-security.ts).

### Testing RBAC locally

After provisioning a tenant (Phase 1 step 4), seed it with sample data:

```bash
npm run db:seed-tenant -- --slug=acme-corp --password=SomeStrongPassword123
```

This creates a company owner, an `hr_admin` scoped to "Engineering," a
manager, and two employees — one in Engineering, one in Sales — both
reporting to the same manager. Log in as the `hr_admin` and confirm the
Sales employee's compensation is absent from `/api/employees` while the
Engineering employee's is present.

---

## Getting Started

### Prerequisites

- Node.js ≥ 18.18
- A MongoDB Atlas cluster (free M0 tier is sufficient for development)
- A Vercel account (for deployment)

### 1. Install dependencies

```bash
npm install
```

### 2. Configure environment variables

```bash
cp .env.example .env.local
```

Edit `.env.local` and set `MONGODB_URI` to your Atlas connection string.

Generate JWT signing keys:

```bash
openssl genrsa -out private.pem 4096
openssl rsa -in private.pem -pubout -out public.pem
```

Then paste the PEM contents into `JWT_PRIVATE_KEY` / `JWT_PUBLIC_KEY` in
`.env.local` (see the format notes in `.env.example`). Delete the local
`private.pem` / `public.pem` files once copied — don't leave key material
sitting around as loose files (`*.pem` is gitignored, but local hygiene
still matters).

> **Security note:** `.env.local` is gitignored. Never commit real
> credentials or private keys. If a credential is ever pasted into a chat,
> ticket, doc, or commit, rotate/regenerate it immediately regardless of
> whether you believe it was exposed.

### 3. Bootstrap the platform database

```bash
npm run db:seed-platform
```

This creates `platform_admin.tenants` and `platform_admin.super_admins`
with their JSON Schema validators and indexes.

### 4. Provision your first tenant

```bash
npm run db:provision-tenant -- \
  --slug=acme-corp \
  --name="Acme Corporation" \
  --email=ops@acme-corp.example \
  --plan=enterprise \
  --seats=50
```

This creates the physical database `tenant_acme_corp`, seeds its
`employees` collection with indexes, and registers the tenant in
`platform_admin.tenants`.

### 5. Verify

```bash
npm run db:list-tenants
npm run dev
```

Then visit `http://localhost:3000/api/health/db` — you should see:

```json
{ "status": "ok", "database": "platform_admin", "latencyMs": 42, "timestamp": "..." }
```

---

## Deploying

### GitHub

```bash
git add .
git commit -m "Phase 1: database layer and tenant provisioning"
git branch -M main
git remote add origin https://github.com/<your-username>/<your-repo>.git
git push -u origin main
```

### Vercel

1. Go to [vercel.com/new](https://vercel.com/new) and import the GitHub repo.
2. In **Project Settings → Environment Variables**, add `MONGODB_URI` and
   `PLATFORM_ADMIN_DB` (and any others from `.env.example`) for the
   **Production**, **Preview**, and **Development** environments. Use a
   **separate Atlas database user with least-privilege access** for
   Preview/Development if possible, distinct from the Production credential.
3. Deploy. Vercel auto-detects the Next.js framework from `vercel.json`.
4. Confirm `https://<your-project>.vercel.app/api/health/db` returns
   `"status": "ok"`.

In Atlas, also confirm **Network Access** allows connections from Vercel —
either `0.0.0.0/0` (acceptable since auth is still required, common for
serverless with dynamic IPs) or Atlas's
[Vercel integration](https://www.mongodb.com/docs/atlas/reference/partner-integrations/vercel/)
for a tighter setup.

---

## Project Structure

```
hris-platform/
├── docs/
│   └── ARCHITECTURE_ISOLATION.md     # Phase 1.1 — isolation trade-off analysis
├── scripts/                           # Standalone CLI tools (run via tsx, not Next.js runtime)
│   ├── provision-tenant.ts
│   ├── seed-platform-admin.ts
│   └── list-tenants.ts
├── src/
│   ├── middleware.ts                  # Phase 2.1 — Edge Middleware (auth gateway)
│   ├── app/
│   │   ├── api/
│   │   │   ├── auth/
│   │   │   │   ├── super-admin/login/route.ts
│   │   │   │   ├── company/login/route.ts
│   │   │   │   ├── employee/login/route.ts
│   │   │   │   └── logout/route.ts
│   │   │   ├── employees/route.ts     # Sample protected route
│   │   │   └── health/db/route.ts
│   │   ├── layout.tsx
│   │   └── page.tsx
│   ├── types/
│   │   └── jwt.ts                     # Phase 2.3 — 3-persona JWT payload types
│   └── lib/
│       ├── auth/
│       │   ├── jwt.ts                 # Sign/verify (jose, RS256)
│       │   ├── password.ts            # bcrypt hashing
│       │   ├── cookies.ts             # HttpOnly cookie helpers
│       │   ├── request-context.ts     # Trusted-header reader for API routes
│       │   └── tenant-resolution.ts   # slug → tenant database lookup
│       └── db/
│           ├── connection.ts          # Phase 1.2 — cached connection singleton
│           ├── platform-schema.ts     # Phase 1.3 — tenants collection schema
│           └── tenant-auth-schema.ts  # company_owners / employees auth schema
├── .env.example
├── next.config.js
├── package.json
├── tsconfig.json
└── vercel.json
```

## Phase 4 — Serverless Background Tasks & Payroll Processing

### What's implemented

| Component | File |
|---|---|
| Inngest client initialization | [`src/inngest/client.ts`](./src/inngest/client.ts) |
| Payroll calculation and transaction logic | [`src/lib/payroll/processor.ts`](./src/lib/payroll/processor.ts) |
| Inngest function definitions (orchestration + batching) | [`src/inngest/functions.ts`](./src/inngest/functions.ts) |
| Inngest webhook handler (event routing) | [`src/app/api/inngest/route.ts`](./src/app/api/inngest/route.ts) |
| Trigger payroll processing endpoint | [`src/app/api/payroll/run/route.ts`](./src/app/api/payroll/run/route.ts) |
| Payroll audit log viewer | [`src/app/api/payroll/audit-logs/route.ts`](./src/app/api/payroll/audit-logs/route.ts) |

### The problem Phase 4 solves

Vercel serverless functions timeout after 10 minutes. Processing monthly
payroll for 5,000 employees (fetching records, calculating withholdings,
writing results) easily exceeds this. Naïve approaches like "just process
them faster" hit the wall of serialized execution.

**Solution: Inngest orchestration + chunking**

1. User calls `POST /api/payroll/run` with month=2026-01
2. Endpoint emits `hris/payroll.requested` event to Inngest (non-blocking,
   returns immediately)
3. Inngest's `orchestratePayrollRun` function fetches all 5,000 employees
   and chunks them into N batches (e.g., 50 batches of 100 employees each)
4. For each batch, Inngest emits a `hris/payroll.process_batch` event
5. Each batch function runs independently in ~1 second, completes safely
   within Vercel's timeout, and reports success/failure
6. If a batch fails, Inngest retries that batch alone (not all 5,000
   employees) up to 3 times
7. Results are recorded in `payroll_audit_logs` so users can track progress

### Atomicity guarantee via MongoDB Transactions

All writes within a single batch (payroll records + audit log entry) happen
in a MongoDB transaction — either all commit or all roll back. This
prevents the data corruption scenario where "an employee got a payroll
record written, but the audit log entry didn't," leaving the database in
an inconsistent state.

### Simplified tax calculation

The included `calculateTaxWithholding()` is a stub (7.65% FICA + 12%
federal). A production system needs:
- Per-state federal withholding tables (Form W-4)
- State and local income tax withholding
- Special elections per employee

Integrate a real tax library (TaxJar, ADP APIs, etc.) before going live.

### Testing locally (without Inngest cloud)

Inngest provides a local dev server for testing. Install and run:

```bash
npm install -g inngest
inngest dev
```

Then in another terminal:

```bash
npm run dev
```

Make a request:

```bash
curl -X POST http://localhost:3000/api/payroll/run \
  -H "Content-Type: application/json" \
  -H "Cookie: hris_session=<your-jwt-cookie>" \
  -d '{"month": "2026-01"}'
```

The Inngest dev server logs will show the orchestration and batch events
executing locally.

## Phase 5 — Hardening, Compliance & Production Secure Deployment

### What's implemented

| Component | File |
|---|---|
| CSFLE configuration (PII encryption at driver level) | [`src/lib/security/csfle.ts`](./src/lib/security/csfle.ts) |
| IDOR hardening authorization checks | [`src/lib/security/idor.ts`](./src/lib/security/idor.ts) |
| GDPR Right to be Forgotten logic | [`src/lib/security/gdpr.ts`](./src/lib/security/gdpr.ts) |
| NoSQL injection prevention helpers | [`src/lib/security/nosql-injection.ts`](./src/lib/security/nosql-injection.ts) |
| Tenant deletion API endpoint | [`src/app/api/admin/tenant/request-deletion/route.ts`](./src/app/api/admin/tenant/request-deletion/route.ts) |
| Production security checklist | [`docs/PHASE_5_SECURITY_CHECKLIST.md`](./docs/PHASE_5_SECURITY_CHECKLIST.md) |

### CSFLE (Client-Side Field Level Encryption)

Sensitive PII fields (SSN, government ID, DOB, address) are encrypted at the
application layer before being sent to MongoDB. The database never sees
plaintext. Supports both local master keys (for MVP) and cloud KMS (AWS/Azure/GCP)
for production.

**Setup steps documented in** [`src/lib/security/csfle.ts`](./src/lib/security/csfle.ts).

### IDOR Hardening

Every endpoint that returns a single resource (e.g., `GET /api/employees/EMP-00123`)
must call `authorizeEmployeeRead()` or equivalent BEFORE returning data. Rules:

- `company_owner` sees any employee in their tenant
- `hr_admin` sees employees in their own department only
- `manager` sees their direct reports only
- `employee` sees only themselves

Authorization is checked against the SPECIFIC resource, not just the requester's
role — prevents guessing/iterating through employee IDs.

### GDPR Right to be Forgotten

Two-step deletion flow: `POST /api/admin/tenant/request-deletion`

1. **First request** (no body): Returns a request ID + 30-minute confirmation deadline
2. **Second request** (confirmation=true + requestId): Confirms deletion

Once confirmed, the tenant's entire database is dropped. Immutable audit logs
record the deletion. Backups are marked for destruction per MongoDB/Vercel policies.

### NoSQL Injection Prevention

Helpers enforce that user-supplied query filters are primitives only (strings,
numbers, booleans), never objects. Field names are whitelisted and validated.
Prevents attacks like `GET /api/employees?filter={$ne: null}`.

### Security Checklist

Before production deployment, complete the checklist in
[`docs/PHASE_5_SECURITY_CHECKLIST.md`](./docs/PHASE_5_SECURITY_CHECKLIST.md).
Covers database encryption, authentication, IDOR hardening, GDPR compliance,
dependency audits, and deployment runbook.

## Security Architecture Overview

```
                         ┌──────────────────────────────────────────┐
                         │   VERCEL EDGE RUNTIME                    │
                         │  (src/middleware.ts)                     │
                         │  - Parse subdomain → tenantId            │
                         │  - Verify RS256 JWT                      │
                         │  - Inject x-tenant-id header             │
                         │  - Reject cross-tenant requests          │
                         └──────────────────────────────────────────┘
                                          ↓
        ┌─────────────────────────────────────────────────────────────┐
        │   VERCEL SERVERLESS FUNCTIONS                               │
        │   ─────────────────────────────────────────────────────────  │
        │  • Field-level RBAC (Phase 3)                               │
        │    - hr_admin can only see dept salary                      │
        │    - manager can only see direct reports                    │
        │                                                             │
        │  • IDOR hardening (Phase 5)                                │
        │    - Every resource checked: authorized_to_see?(id)        │
        │    - 403 for both "not found" and "denied"                │
        │                                                             │
        │  • NoSQL injection prevention (Phase 5)                    │
        │    - Whitelist filter fields                               │
        │    - Validate field names                                  │
        │    - Reject object filters                                 │
        │                                                             │
        │  • Async payroll (Phase 4)                                 │
        │    - Inngest chunks 5000 employees into batches            │
        │    - Each batch runs in <1s, safe from timeouts            │
        └─────────────────────────────────────────────────────────────┘
                                          ↓
        ┌─────────────────────────────────────────────────────────────┐
        │   MONGODB ATLAS (Tenant Databases)                          │
        │   ─────────────────────────────────────────────────────────  │
        │  • Physical isolation                                        │
        │    - Each tenant: separate database                         │
        │    - No shared collections                                  │
        │    - GDPR erasure: db.dropDatabase() (complete removal)     │
        │                                                             │
        │  • CSFLE encryption (Phase 5)                              │
        │    - PII fields encrypted at driver before write           │
        │    - Database never sees plaintext SSN/gov ID              │
        │    - MongoDB backups contain only ciphertext               │
        │                                                             │
        │  • JSON Schema validation                                  │
        │    - Invalid documents rejected at insert                  │
        │    - Schemas enforced per collection                       │
        └─────────────────────────────────────────────────────────────┘
```

**Key invariants enforced by this architecture:**

1. **Tenant isolation**: Middleware verifies tenantId, all downstream code uses it
   to select the correct database. Cross-tenant queries are impossible.

2. **Authorization before data fetch**: Field-level RBAC projection is computed
   BEFORE queries run, so sensitive fields are never fetched for unauthorized
   requesters.

3. **IDOR checks per resource**: Every endpoint that returns a single record calls
   `authorizeEmployeeRead()` to verify the requester can access THAT specific record.

4. **Encryption at rest**: CSFLE encrypts PII at the application layer, so
   MongoDB itself never stores plaintext.

5. **Audit trail**: All sensitive operations (logins, payroll, deletions) are
   logged immutably for compliance.

## Roadmap

- [x] **Phase 1** — Database setup & connection pooling
- [x] **Phase 2** — Gateway middleware & persona logins (Super Admin / Company / Employee)
- [x] **Phase 3** — Core HR & document workflows (employees, org chart via `$graphLookup`, field-level RBAC)
- [x] **Phase 4** — Serverless background tasks & payroll processing (Inngest event orchestration, MongoDB transactions)
- [x] **Phase 5** — Hardening, compliance & production secure deployment (CSFLE, IDOR, GDPR erasure, security checklist)
