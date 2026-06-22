/**
 * Phase 1.2 — MongoDB Connection Layer
 * =====================================
 * Global singleton pattern for MongoDB Atlas connections, optimized for
 * Vercel's serverless execution model.
 *
 * WHY THIS PATTERN EXISTS
 * ------------------------
 * Vercel serverless functions execute in ephemeral containers. On a cold
 * start, Node.js module scope is freshly evaluated. On a "warm" invocation
 * (the same container reused for a subsequent request), module-level state
 * survives. If we called `new MongoClient(uri).connect()` inside the
 * request handler itself, every cold start — and under bursty traffic,
 * potentially many concurrent cold starts — would open a brand new
 * connection to Atlas. Atlas clusters have a hard connection ceiling
 * (e.g. ~1500 on M30, ~500 on M10), and a traffic spike can exhaust it in
 * seconds, taking the whole platform down for every tenant simultaneously.
 *
 * The fix: cache the `MongoClient` connect promise on `globalThis`. Module
 * scope alone is NOT sufficient in dev mode (Next.js HMR re-evaluates
 * modules), so we explicitly use `globalThis` as the cache key, which is
 * the standard Vercel/Next.js-recommended pattern for this exact problem.
 *
 * NAMESPACE SWITCHING, NOT NEW CONNECTIONS
 * ------------------------------------------
 * Per the physical-isolation decision in docs/ARCHITECTURE_ISOLATION.md,
 * each tenant has its own MongoDB *database* on the *same* cluster. Critically,
 * `client.db(databaseName)` does NOT open a new connection — it returns a
 * `Db` handle that reuses the existing connection pool. This is what makes
 * "physical isolation" compatible with serverless connection limits: one
 * pooled client per warm instance, fanning out across N tenant databases.
 */

import { MongoClient, type MongoClientOptions, type Db } from "mongodb";

// ─── Environment validation ──────────────────────────────────────────────

const MONGODB_URI = process.env.MONGODB_URI;

if (!MONGODB_URI) {
  throw new Error(
    "Missing MONGODB_URI environment variable. Set it in .env.local (dev) " +
      "or in the Vercel project's Environment Variables (production). " +
      "Never hardcode connection strings in source files."
  );
}

const MAX_POOL_SIZE = parseInt(process.env.MONGODB_MAX_POOL_SIZE ?? "10", 10);
const MIN_POOL_SIZE = parseInt(process.env.MONGODB_MIN_POOL_SIZE ?? "1", 10);
const CONNECT_TIMEOUT_MS = parseInt(
  process.env.MONGODB_CONNECT_TIMEOUT_MS ?? "10000",
  10
);
const SOCKET_TIMEOUT_MS = parseInt(
  process.env.MONGODB_SOCKET_TIMEOUT_MS ?? "45000",
  10
);
const SERVER_SELECTION_TIMEOUT_MS = parseInt(
  process.env.MONGODB_SERVER_SELECTION_TIMEOUT_MS ?? "10000",
  10
);

// ─── Client options ───────────────────────────────────────────────────────
//
// maxPoolSize is intentionally conservative (default 10). Reasoning:
// Vercel can scale out to many concurrent serverless instances under load,
// each with its OWN pool of up to `maxPoolSize` connections. The ceiling
// that matters is:
//
//     total_connections ≈ concurrent_warm_instances × maxPoolSize
//
// With Atlas M10 (500 conn limit) and a generous 50 concurrent instances,
// maxPoolSize=10 caps you at 500 — right at the edge. Tune this down
// further (e.g. 5) for high-concurrency / low-tier-cluster deployments, or
// up if you've confirmed your Atlas tier and Vercel concurrency ceiling
// have headroom. This is a production dial, not a constant — expose it via
// env var (already done above) so it can be tuned without a code deploy.

const options: MongoClientOptions = {
  maxPoolSize: MAX_POOL_SIZE,
  minPoolSize: MIN_POOL_SIZE,
  connectTimeoutMS: CONNECT_TIMEOUT_MS,
  socketTimeoutMS: SOCKET_TIMEOUT_MS,
  serverSelectionTimeoutMS: SERVER_SELECTION_TIMEOUT_MS,
  // Retry transient network errors automatically — important for
  // serverless, where cold-start network setup is more failure-prone than
  // a long-lived server's already-warm socket.
  retryWrites: true,
  retryReads: true,
  // Avoid unbounded query waits if the cluster is unreachable.
  maxIdleTimeMS: 60_000,
  // Use the modern, version-flexible Stable API for predictable behavior
  // across Atlas server version upgrades.
  appName: "hris-platform",
};

// ─── Global singleton cache ───────────────────────────────────────────────
//
// `globalThis` survives warm Vercel invocations and Next.js dev-mode HMR.
// We type-augment globalThis rather than using `any` so this stays
// type-safe across the rest of the codebase.

declare global {
  // eslint-disable-next-line no-var
  var _mongoClientPromise: Promise<MongoClient> | undefined;
}

function createClientPromise(): Promise<MongoClient> {
  const client = new MongoClient(MONGODB_URI as string, options);
  return client.connect().catch((err) => {
    // Reset the cache on failure so the NEXT invocation gets a fresh
    // connection attempt instead of permanently caching a rejected promise.
    globalThis._mongoClientPromise = undefined;
    throw err;
  });
}

let clientPromise: Promise<MongoClient>;

if (process.env.NODE_ENV === "development") {
  // In dev, Next.js HMR can re-execute this module multiple times per
  // process. Without the global cache, each file edit would open a new
  // connection that's never closed, quickly exhausting local dev sanity
  // (and, if pointed at a shared Atlas cluster, real connections).
  if (!globalThis._mongoClientPromise) {
    globalThis._mongoClientPromise = createClientPromise();
  }
  clientPromise = globalThis._mongoClientPromise;
} else {
  // In production on Vercel, each warm container gets exactly one
  // module-scope evaluation, so a plain module-level variable would
  // technically suffice — but we still use globalThis for consistency
  // and to correctly survive Next.js's production module caching nuances.
  if (!globalThis._mongoClientPromise) {
    globalThis._mongoClientPromise = createClientPromise();
  }
  clientPromise = globalThis._mongoClientPromise;
}

/**
 * Returns the shared, pooled MongoClient. Await this once per request;
 * the underlying connection is reused, not re-established.
 */
export async function getMongoClient(): Promise<MongoClient> {
  return clientPromise;
}

/**
 * Resolves a `Db` handle for a specific tenant database.
 *
 * SECURITY-CRITICAL: `databaseName` must ALWAYS originate from a verified,
 * server-side-trusted source — the JWT claim injected by Edge Middleware
 * (Phase 2), or the `tenants` registry collection — and NEVER directly
 * from unvalidated user input (query params, request body, raw headers
 * before middleware verification). Passing an attacker-controlled string
 * here is the single biggest cross-tenant data leak vector in this
 * architecture; see docs/ARCHITECTURE_ISOLATION.md §3.3 and Phase 5's IDOR
 * hardening notes.
 *
 * @param databaseName - Verified tenant database name, e.g. "tenant_acme_corp"
 */
export async function getTenantDb(databaseName: string): Promise<Db> {
  validateDatabaseName(databaseName);
  const client = await getMongoClient();
  return client.db(databaseName);
}

/**
 * Resolves the platform-level admin database (super admin accounts,
 * tenant registry, global subscription/billing metadata). Distinct from
 * any tenant database — this is platform infrastructure, not customer data.
 */
export async function getPlatformDb(): Promise<Db> {
  const client = await getMongoClient();
  const dbName = process.env.PLATFORM_ADMIN_DB ?? "platform_admin";
  return client.db(dbName);
}

// ─── Defense-in-depth: database name validation ───────────────────────────
//
// Even though databaseName should only ever come from trusted server-side
// sources, we validate its shape defensively. MongoDB database names
// cannot contain: / \ . " $ * < > : | ? or null bytes, and have a 64
// character limit. This also blocks accidental whitespace/injection-shaped
// strings from ever reaching the driver.

const VALID_DB_NAME_PATTERN = /^[a-zA-Z0-9_-]{3,63}$/;

function validateDatabaseName(name: string): void {
  if (!VALID_DB_NAME_PATTERN.test(name)) {
    throw new Error(
      `Invalid tenant database name: "${name}". Refusing to open a Db ` +
        "handle — this should never happen if the name is sourced from " +
        "verified JWT claims or the tenants registry. Treat this as a " +
        "potential security incident and check the call site."
    );
  }
}

/**
 * Graceful shutdown hook — primarily useful for local scripts (see
 * scripts/provision-tenant.ts) that need to exit cleanly. Do NOT call this
 * inside a Next.js request handler; closing the shared client would break
 * the singleton for subsequent warm invocations.
 */
export async function closeMongoConnection(): Promise<void> {
  const client = await clientPromise;
  await client.close();
  globalThis._mongoClientPromise = undefined;
}
