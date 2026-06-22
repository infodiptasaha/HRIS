/**
 * Phase 1 — Tenant Provisioning Script
 * ======================================
 * Creates a new tenant: provisions its physical MongoDB database AND
 * registers it in the `platform_admin.tenants` collection in a single
 * operation.
 *
 * USAGE:
 *   npm run db:provision-tenant -- --slug=acme-corp --name="Acme Corporation" --email=ops@acme-corp.example --plan=enterprise
 *
 * This is a standalone Node script (run via `tsx`), NOT part of the
 * Next.js request lifecycle — it uses its own short-lived MongoClient
 * rather than the request-scoped singleton in src/lib/db/connection.ts,
 * since long-running scripts shouldn't borrow the serverless-tuned pool.
 */

import { MongoClient } from "mongodb";
import {
  tenantsCollectionValidator,
  tenantsIndexes,
  type TenantDocument,
  type TenantPlan,
} from "../src/lib/db/platform-schema";
import {
  employeesCollectionValidator,
  employeesPhase3Indexes,
} from "../src/lib/db/employee-schema";
import {
  companyOwnersValidator,
  companyOwnersIndexes,
} from "../src/lib/db/tenant-auth-schema";

function parseArgs(): Record<string, string> {
  const args: Record<string, string> = {};
  for (const arg of process.argv.slice(2)) {
    const match = arg.match(/^--([^=]+)=(.*)$/);
    if (match) args[match[1]] = match[2];
  }
  return args;
}

const PLAN_DEFAULTS: Record<
  TenantPlan,
  { maxEmployees: number; advancedReporting: boolean; ssoEnabled: boolean }
> = {
  starter: { maxEmployees: 50, advancedReporting: false, ssoEnabled: false },
  professional: {
    maxEmployees: 250,
    advancedReporting: true,
    ssoEnabled: false,
  },
  enterprise: {
    maxEmployees: 5000,
    advancedReporting: true,
    ssoEnabled: true,
  },
};

async function main() {
  const args = parseArgs();
  const slug = args.slug;
  const companyName = args.name;
  const contactEmail = args.email;
  const plan = (args.plan ?? "starter") as TenantPlan;
  const seats = parseInt(args.seats ?? "10", 10);

  if (!slug || !companyName || !contactEmail) {
    console.error(
      "Usage: npm run db:provision-tenant -- --slug=acme-corp " +
        '--name="Acme Corporation" --email=ops@acme-corp.example ' +
        "[--plan=starter|professional|enterprise] [--seats=10]"
    );
    process.exit(1);
  }

  const slugPattern = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;
  if (!slugPattern.test(slug)) {
    console.error(
      `Invalid slug "${slug}". Must be lowercase alphanumeric + hyphens, ` +
        "3-63 chars, not starting/ending with a hyphen."
    );
    process.exit(1);
  }

  if (!(plan in PLAN_DEFAULTS)) {
    console.error(
      `Invalid plan "${plan}". Must be one of: ${Object.keys(PLAN_DEFAULTS).join(", ")}`
    );
    process.exit(1);
  }

  const MONGODB_URI = process.env.MONGODB_URI;
  if (!MONGODB_URI) {
    console.error("MONGODB_URI not set. Check your .env.local.");
    process.exit(1);
  }

  const databaseName = `tenant_${slug.replace(/-/g, "_")}`;
  const platformDbName = process.env.PLATFORM_ADMIN_DB ?? "platform_admin";

  console.log(`\n→ Provisioning tenant "${slug}" (${companyName})`);
  console.log(`  Database name: ${databaseName}`);
  console.log(`  Plan: ${plan}\n`);

  const client = new MongoClient(MONGODB_URI);

  try {
    await client.connect();

    // ── Step 1: Check for slug collision in the registry ──
    const platformDb = client.db(platformDbName);
    const tenantsCollection = platformDb.collection<TenantDocument>("tenants");

    const existing = await tenantsCollection.findOne({ slug });
    if (existing) {
      console.error(`✗ Tenant with slug "${slug}" already exists. Aborting.`);
      process.exit(1);
    }

    // ── Step 2: Ensure the tenants collection + validator + indexes exist ──
    // (Idempotent — safe to run even if already created by seed script.)
    const collections = await platformDb
      .listCollections({ name: "tenants" })
      .toArray();

    if (collections.length === 0) {
      await platformDb.createCollection("tenants", {
        validator: tenantsCollectionValidator,
        validationLevel: "strict",
        validationAction: "error",
      });
      console.log("  ✓ Created platform_admin.tenants with JSON Schema validator");
    }

    await tenantsCollection.createIndexes(
      tenantsIndexes.map((idx) => ({ ...idx }))
    );

    // ── Step 3: Provision the physical tenant database ──
    // MongoDB creates databases lazily on first write, so we explicitly
    // create a marker collection to make the database "real" immediately,
    // and to seed required collections/validators for this tenant's data
    // (employees, payroll_runs, audit_logs — defined fully in Phase 3).
    const tenantDb = client.db(databaseName);

    await tenantDb.createCollection("_tenant_metadata");
    await tenantDb.collection("_tenant_metadata").insertOne({
      slug,
      companyName,
      provisionedAt: new Date(),
      schemaVersion: 1,
    });

    // Pre-create the employees collection with the FULL Phase 3 schema
    // validator and index set — newly provisioned tenants get the
    // complete, current schema from day one rather than the Phase 1
    // placeholder, with no migration step needed later.
    await tenantDb.createCollection("employees", {
      validator: employeesCollectionValidator,
      validationLevel: "strict",
      validationAction: "error",
    });
    await tenantDb.collection("employees").createIndexes([
      { key: { employeeId: 1 }, name: "uniq_employeeId", unique: true },
      { key: { email: 1 }, name: "uniq_email", unique: true },
      { key: { managerId: 1 }, name: "idx_managerId" },
      { key: { "employment.status": 1 }, name: "idx_employment_status" },
      ...employeesPhase3Indexes.map((idx) => ({ ...idx })),
    ]);

    // Company owners collection (the tenant admin persona — see Phase 2's
    // company login route).
    await tenantDb.createCollection("company_owners", {
      validator: companyOwnersValidator,
      validationLevel: "strict",
      validationAction: "error",
    });
    await tenantDb
      .collection("company_owners")
      .createIndexes(companyOwnersIndexes.map((idx) => ({ ...idx })));

    console.log(`  ✓ Provisioned physical database "${databaseName}"`);

    // ── Step 4: Register the tenant ──
    const now = new Date();
    const periodEnd = new Date(now);
    periodEnd.setFullYear(periodEnd.getFullYear() + 1);

    const planDefaults = PLAN_DEFAULTS[plan];

    const tenantDoc: TenantDocument = {
      slug,
      companyName,
      databaseName,
      databaseHost: null,
      subscription: {
        plan,
        status: "trial",
        seatsLicensed: seats,
        seatsUsed: 0,
        currentPeriodStart: now,
        currentPeriodEnd: periodEnd,
        trialEndsAt: new Date(now.getTime() + 14 * 24 * 60 * 60 * 1000), // 14-day trial
      },
      features: {
        payrollProcessing: plan !== "starter",
        advancedReporting: planDefaults.advancedReporting,
        ssoEnabled: planDefaults.ssoEnabled,
        maxEmployees: planDefaults.maxEmployees,
      },
      contactEmail,
      isActive: true,
      createdAt: now,
      updatedAt: now,
    };

    const result = await tenantsCollection.insertOne(tenantDoc);

    console.log(`  ✓ Registered tenant in platform_admin.tenants`);
    console.log(`\n✓ Done. Tenant registry _id: ${result.insertedId}`);
    console.log(`  Subdomain (once DNS/middleware configured): ${slug}.<your-domain>\n`);
  } catch (err) {
    console.error("✗ Provisioning failed:", err);
    process.exit(1);
  } finally {
    await client.close();
  }
}

main();
