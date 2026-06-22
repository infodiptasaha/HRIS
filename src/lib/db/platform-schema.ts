/**
 * Phase 1.3 — Platform Admin Database Schema
 * ============================================
 * Defines the `platform_admin` database — the single source of truth for:
 *   - `tenants`       Tenant registry: subdomain → database routing, plan/billing state
 *   - `super_admins`  Platform-level operators (see Phase 2 JWT payloads)
 *
 * This database is NOT tenant data. It is platform infrastructure metadata,
 * physically and logically separate from every `tenant_*` database.
 *
 * JSON Schema validators are enforced at the MongoDB collection level
 * (`db.createCollection` with `validator`), giving defense-in-depth beyond
 * application-layer validation (e.g. zod) — malformed documents are
 * rejected by the database itself, even if a buggy script or direct
 * `mongosh` session tries to insert one.
 */

import type { Document } from "mongodb";

// ─── TypeScript types (mirror the JSON Schema below) ──────────────────────

export type TenantPlan = "starter" | "professional" | "enterprise";
export type TenantStatus = "active" | "trial" | "suspended" | "cancelled";

export interface TenantDocument {
  _id?: import("mongodb").ObjectId;
  /** Unique, URL-safe tenant slug. Also the subdomain: {slug}.yourhris.com */
  slug: string;
  /** Human-readable company name */
  companyName: string;
  /**
   * The actual MongoDB database name for this tenant's physical database.
   * Convention: `tenant_{slug}`, but stored explicitly (not derived) so
   * databases can be renamed or migrated without changing the slug, and so
   * a tenant can later be moved to a different physical cluster.
   */
  databaseName: string;
  /**
   * Which Atlas cluster/connection this tenant's database lives on. For
   * Phase 1, all tenants share one cluster (`process.env.MONGODB_URI`), so
   * this is informational/future-proofing for the multi-cluster scaling
   * path described in docs/ARCHITECTURE_ISOLATION.md §6. A null/absent
   * value means "default cluster."
   */
  databaseHost?: string | null;
  subscription: {
    plan: TenantPlan;
    status: TenantStatus;
    seatsLicensed: number;
    seatsUsed: number;
    /** ISO 8601 */
    currentPeriodStart: Date;
    currentPeriodEnd: Date;
    trialEndsAt?: Date | null;
  };
  /** Feature flags resolved per-plan, allowing per-tenant overrides */
  features: {
    payrollProcessing: boolean;
    advancedReporting: boolean;
    ssoEnabled: boolean;
    maxEmployees: number;
  };
  contactEmail: string;
  /** Soft-delete / suspension flag, distinct from `subscription.status` —
   *  this is set by platform ops (e.g. for ToS violations), not billing. */
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

// ─── MongoDB JSON Schema Validator ─────────────────────────────────────────
//
// Applied via `db.createCollection("tenants", { validator: { $jsonSchema: ... } })`
// See scripts/provision-tenant.ts and scripts/seed-platform-admin.ts for
// where this gets applied.

export const tenantsCollectionValidator = {
  $jsonSchema: {
    bsonType: "object",
    title: "Tenant Registry Document",
    required: [
      "slug",
      "companyName",
      "databaseName",
      "subscription",
      "features",
      "contactEmail",
      "isActive",
      "createdAt",
      "updatedAt",
    ],
    properties: {
      slug: {
        bsonType: "string",
        // Lowercase alphanumeric + hyphens, 3-63 chars — must be a valid
        // DNS subdomain label AND satisfy MongoDB db name constraints.
        pattern: "^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$",
        description:
          "URL-safe unique tenant slug, used as subdomain and db name suffix",
      },
      companyName: {
        bsonType: "string",
        minLength: 1,
        maxLength: 200,
      },
      databaseName: {
        bsonType: "string",
        pattern: "^[a-zA-Z0-9_-]{3,63}$",
        description: "Physical MongoDB database name for this tenant",
      },
      databaseHost: {
        bsonType: ["string", "null"],
      },
      subscription: {
        bsonType: "object",
        required: [
          "plan",
          "status",
          "seatsLicensed",
          "seatsUsed",
          "currentPeriodStart",
          "currentPeriodEnd",
        ],
        properties: {
          plan: {
            enum: ["starter", "professional", "enterprise"],
          },
          status: {
            enum: ["active", "trial", "suspended", "cancelled"],
          },
          seatsLicensed: { bsonType: "int", minimum: 0 },
          seatsUsed: { bsonType: "int", minimum: 0 },
          currentPeriodStart: { bsonType: "date" },
          currentPeriodEnd: { bsonType: "date" },
          trialEndsAt: { bsonType: ["date", "null"] },
        },
      },
      features: {
        bsonType: "object",
        required: [
          "payrollProcessing",
          "advancedReporting",
          "ssoEnabled",
          "maxEmployees",
        ],
        properties: {
          payrollProcessing: { bsonType: "bool" },
          advancedReporting: { bsonType: "bool" },
          ssoEnabled: { bsonType: "bool" },
          maxEmployees: { bsonType: "int", minimum: 1 },
        },
      },
      contactEmail: {
        bsonType: "string",
        pattern: "^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$",
      },
      isActive: { bsonType: "bool" },
      createdAt: { bsonType: "date" },
      updatedAt: { bsonType: "date" },
    },
    additionalProperties: true,
  },
};

// ─── Index definitions ─────────────────────────────────────────────────────
//
// Applied programmatically in scripts/provision-tenant.ts /
// scripts/seed-platform-admin.ts via `collection.createIndexes(...)`.

export const tenantsIndexes = [
  {
    // The hottest lookup path: middleware resolves subdomain -> tenant on
    // EVERY request (Phase 2). Unique constraint also prevents duplicate
    // slugs at the database level, not just app validation.
    key: { slug: 1 },
    name: "uniq_slug",
    unique: true,
  },
  {
    key: { databaseName: 1 },
    name: "uniq_databaseName",
    unique: true,
  },
  {
    key: { "subscription.status": 1 },
    name: "idx_subscription_status",
    // Supports platform-admin dashboards filtering "show all trial tenants"
  },
  {
    key: { isActive: 1 },
    name: "idx_isActive",
  },
] as const;

// ─── Example document ──────────────────────────────────────────────────────

export const exampleTenantDocument: TenantDocument = {
  slug: "acme-corp",
  companyName: "Acme Corporation",
  databaseName: "tenant_acme_corp",
  databaseHost: null,
  subscription: {
    plan: "enterprise",
    status: "active",
    seatsLicensed: 500,
    seatsUsed: 247,
    currentPeriodStart: new Date("2026-01-01T00:00:00Z"),
    currentPeriodEnd: new Date("2027-01-01T00:00:00Z"),
    trialEndsAt: null,
  },
  features: {
    payrollProcessing: true,
    advancedReporting: true,
    ssoEnabled: true,
    maxEmployees: 1000,
  },
  contactEmail: "ops@acme-corp.example",
  isActive: true,
  createdAt: new Date("2026-01-01T00:00:00Z"),
  updatedAt: new Date("2026-01-01T00:00:00Z"),
};
