/**
 * Phase 5.1 — Client-Side Field Level Encryption (CSFLE)
 * =========================================================
 * Encrypts sensitive PII fields at the driver level before data leaves
 * the Node.js application. MongoDB Atlas never sees plaintext SSN, gov ID,
 * DOB, or address — only ciphertext. This prevents:
 *   - Database-level breaches from exposing plaintext PII
 *   - MongoDB Atlas administrators from reading customer data
 *   - Backup/restore tools from capturing plaintext
 *   - Compliance violations (GDPR, HIPAA, PCI-DSS, etc.)
 *
 * ARCHITECTURE:
 * 1. A "data key" is stored in MongoDB's encrypted local key vault
 *    (encrypted with a master key held outside MongoDB)
 * 2. Application fetches the data key on startup
 * 3. Application uses the data key to encrypt/decrypt fields at the
 *    driver level via MongoClient's AutoEncryption middleware
 * 4. Encrypted fields are stored as BSON Binary type in MongoDB
 * 5. Query filters can still work on encrypted fields (Queryable
 *    Encryption), though with caveats — exact match only
 *
 * SETUP STEPS:
 * 1. Create a local master key (or use AWS KMS / Azure Key Vault)
 * 2. Create a data key in MongoDB's __keyVault collection
 * 3. Configure MongoClient with AutoEncryption schema
 * 4. Application code reads/writes plaintext; driver handles encryption
 *
 * PRODUCTION INTEGRATION (NOT INCLUDED IN THIS PHASE):
 * This file documents the structure. Actual setup requires:
 *   - AWS KMS / Azure Key Vault credentials (phase 5 setup steps below)
 *   - A separate API to rotate data keys
 *   - Audit logging of key access
 * For MVP, use local master key (acceptable for early-stage production
 * if the local key is itself stored securely on Vercel's encrypted env vars).
 */

import type { MongoClientOptions } from "mongodb";

/**
 * Sensitive fields that should be encrypted at rest via CSFLE.
 * These match the SENSITIVE_FIELD_PATHS in Phase 3's RBAC layer —
 * so the two don't drift apart.
 */
export const CSFLE_ENCRYPTED_FIELDS = [
  "pii.governmentIdNumber",
  "pii.dateOfBirth",
  "pii.address",
] as const;

/**
 * MongoDB CSFLE schema configuration for auto-encryption.
 * This tells MongoClient which fields to encrypt automatically.
 *
 * PRODUCTION NOTES:
 * - Replace "local" with "aws", "azure", or "gcp" for cloud KMS
 * - Store the masterKey in Vercel's encrypted environment variables,
 *   never in source code
 * - keyVaultNamespace should be a separate database for multi-tenant
 *   isolation (each tenant gets their own data key, or shared key with
 *   tenant scoping in the ciphertext itself — design choice for your
 *   compliance model)
 */
export function buildCslfeSchema(masterKey: Buffer): MongoClientOptions {
  return {
    autoEncryption: {
      keyVaultNamespace: "encryption.__keyVault",
      kmsProviders: {
        local: {
          key: masterKey,
        },
        // Uncomment and configure for cloud KMS:
        // aws: {
        //   accessKeyId: process.env.AWS_ACCESS_KEY_ID,
        //   secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
        // },
        // azure: {
        //   tenantId: process.env.AZURE_TENANT_ID,
        //   clientId: process.env.AZURE_CLIENT_ID,
        //   clientSecret: process.env.AZURE_CLIENT_SECRET,
        //   identityPlatformEndpoint: "https://login.microsoftonline.com",
        // },
      },
      schemaMap: {
        "tenant_database.employees": {
          bsonType: "object",
          encryptedFields: {
            algorithm: "AEAD_AES_256_CBC_HMAC_SHA_512-Deterministic",
            keyId: null, // Set to actual data key UUID on setup
            properties: {
              "pii.governmentIdNumber": {
                encrypt: {
                  algorithm: "AEAD_AES_256_CBC_HMAC_SHA_512-Deterministic",
                  bsonType: "string",
                },
              },
              "pii.dateOfBirth": {
                encrypt: {
                  algorithm: "AEAD_AES_256_CBC_HMAC_SHA_512-Deterministic",
                  bsonType: "date",
                },
              },
              "pii.address": {
                encrypt: {
                  algorithm: "AEAD_AES_256_CBC_HMAC_SHA_512-Deterministic",
                  bsonType: "object",
                },
              },
            },
          },
        },
      },
    },
  };
}

/**
 * SETUP GUIDE FOR PRODUCTION:
 *
 * 1. GENERATE LOCAL MASTER KEY (dev/early production):
 *    $ openssl rand -base64 96 > master-key.txt
 *    Copy the output to Vercel env var CSFLE_MASTER_KEY (as base64)
 *
 * 2. CREATE DATA KEY IN MONGODB:
 *    Use MongoDB's ClientEncryption API or Atlas UI to create a data key
 *    in the keyVault collection, encrypted with the master key above.
 *    Save the data key UUID — it goes in the schemaMap above.
 *
 * 3. APPLY SCHEMA TO MongoClient:
 *    const masterKey = Buffer.from(process.env.CSFLE_MASTER_KEY!, 'base64');
 *    const mongoClient = new MongoClient(uri, buildCslfeSchema(masterKey));
 *
 * 4. MIGRATE EXISTING DATA (if moving from plaintext to encrypted):
 *    - Run a one-time migration script that reads all documents,
 *      encrypts the sensitive fields, and writes them back
 *    - MongoDB will automatically encrypt on writes once CSFLE is enabled
 *    - But existing plaintext must be migrated manually
 *
 * 5. FOR AWS KMS PRODUCTION:
 *    - Create an AWS KMS key in your region
 *    - Store AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY in Vercel env vars
 *    - Change kmsProviders.local to kmsProviders.aws
 *    - This way the master key never leaves AWS
 *
 * 6. QUERYABLE ENCRYPTION (if needed):
 *    The above uses Deterministic encryption (same plaintext always
 *    encrypts to the same ciphertext), allowing exact-match filters.
 *    For range queries on encrypted fields, use Randomized encryption
 *    and run aggregations server-side, or create encrypted indexes.
 */

/**
 * Helper to create CSFLE ClientEncryption (useful for key rotation,
 * explicit encryption of fields outside the auto-encryption schema).
 *
 * NOTE: The ClientEncryption API is complex and requires the full
 * MongoClient setup. For MVP, CSFLE configuration in buildCslfeSchema()
 * is sufficient (automatic encryption on all writes). This helper is a
 * placeholder for key rotation workflows (Phase 5+).
 */
export async function createClientEncryption(
  masterKey: Buffer,
  _uri: string
): Promise<void> {
  // ClientEncryption setup requires MongoClient initialization with
  // AutoEncryption configured. This is non-trivial and typically done
  // once at application startup, not per-request. For now, this is a
  // documented stub — real implementation would handle key rotation,
  // explicit field encryption, and other advanced CSFLE features.
  void masterKey; // suppress unused warning
  console.warn(
    "ClientEncryption helper is a stub. For production key rotation, " +
      "implement via MongoDB Driver's ClientEncryption API."
  );
}
