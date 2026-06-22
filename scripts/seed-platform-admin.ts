/**
 * Phase 1 — Platform Admin Bootstrap Script
 * ============================================
 * Run ONCE against a fresh Atlas cluster to initialize the platform_admin
 * database: creates the `tenants` collection (with validator + indexes)
 * and the `super_admins` collection skeleton (full super-admin auth logic
 * arrives in Phase 2 — this just establishes the collection + indexes so
 * the schema exists before any tenant or admin is created).
 *
 * USAGE:
 *   npm run db:seed-platform
 *
 * Safe to re-run — all operations are idempotent.
 */

import { MongoClient } from "mongodb";
import { tenantsCollectionValidator, tenantsIndexes } from "../src/lib/db/platform-schema";

const superAdminsValidator = {
  $jsonSchema: {
    bsonType: "object",
    title: "Super Admin Document",
    required: ["email", "passwordHash", "fullName", "isActive", "createdAt"],
    properties: {
      email: {
        bsonType: "string",
        pattern: "^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$",
      },
      passwordHash: { bsonType: "string" },
      fullName: { bsonType: "string", minLength: 1 },
      isActive: { bsonType: "bool" },
      lastLoginAt: { bsonType: ["date", "null"] },
      createdAt: { bsonType: "date" },
    },
    additionalProperties: true,
  },
};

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

    console.log(`\n→ Bootstrapping "${platformDbName}" database\n`);

    // ── tenants collection ──
    const existingCollections = await db.listCollections().toArray();
    const collectionNames = existingCollections.map((c) => c.name);

    if (!collectionNames.includes("tenants")) {
      await db.createCollection("tenants", {
        validator: tenantsCollectionValidator,
        validationLevel: "strict",
        validationAction: "error",
      });
      console.log("  ✓ Created collection: tenants (with JSON Schema validator)");
    } else {
      console.log("  · Collection already exists: tenants");
    }

    await db.collection("tenants").createIndexes(tenantsIndexes.map((i) => ({ ...i })));
    console.log("  ✓ Indexes ensured on tenants");

    // ── super_admins collection ──
    if (!collectionNames.includes("super_admins")) {
      await db.createCollection("super_admins", {
        validator: superAdminsValidator,
        validationLevel: "strict",
        validationAction: "error",
      });
      console.log("  ✓ Created collection: super_admins (with JSON Schema validator)");
    } else {
      console.log("  · Collection already exists: super_admins");
    }

    await db.collection("super_admins").createIndexes([
      { key: { email: 1 }, name: "uniq_email", unique: true },
    ]);
    console.log("  ✓ Indexes ensured on super_admins");

    console.log(`\n✓ platform_admin bootstrap complete.\n`);
    console.log(
      "  Next: create your first super admin account (Phase 2 will add " +
        "a proper hashed-password creation flow). For now, the collection " +
        "exists and is ready.\n"
    );
  } catch (err) {
    console.error("✗ Bootstrap failed:", err);
    process.exit(1);
  } finally {
    await client.close();
  }
}

main();
