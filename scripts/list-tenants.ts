/**
 * Phase 1 — List Tenants Utility
 * =================================
 * Quick CLI to inspect the tenant registry without opening a Mongo shell.
 *
 * USAGE:
 *   npm run db:list-tenants
 */

import { MongoClient } from "mongodb";
import type { TenantDocument } from "../src/lib/db/platform-schema";

async function main() {
  const MONGODB_URI = process.env.MONGODB_URI;
  if (!MONGODB_URI) {
    console.error("MONGODB_URI not set. Check your .env.local.");
    process.exit(1);
  }

  const platformDbName = process.env.PLATFORM_ADMIN_DB ?? "platform_admin";
  const client = new MongoClient(MONGODB_URI);

  try {
    await client.connect();
    const db = client.db(platformDbName);
    const tenants = await db
      .collection<TenantDocument>("tenants")
      .find({})
      .sort({ createdAt: -1 })
      .toArray();

    if (tenants.length === 0) {
      console.log("\nNo tenants provisioned yet. Run `npm run db:provision-tenant`.\n");
      return;
    }

    console.log(`\nFound ${tenants.length} tenant(s):\n`);
    console.table(
      tenants.map((t) => ({
        slug: t.slug,
        company: t.companyName,
        database: t.databaseName,
        plan: t.subscription.plan,
        status: t.subscription.status,
        seats: `${t.subscription.seatsUsed}/${t.subscription.seatsLicensed}`,
        active: t.isActive,
      }))
    );
  } catch (err) {
    console.error("✗ Failed to list tenants:", err);
    process.exit(1);
  } finally {
    await client.close();
  }
}

main();
