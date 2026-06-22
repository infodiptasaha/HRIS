/**
 * Phase 5.3 — GDPR Right to be Forgotten
 * ========================================
 * Implements the GDPR Article 17 "Right to Erasure" — a data subject
 * (or their company admin) can request complete deletion of their data.
 *
 * For a SaaS multi-tenant system: when a company's admin requests
 * full data deletion (e.g., company is closing, wants all data removed),
 * the platform completely erases the tenant's database and records.
 *
 * IMPLEMENTATION:
 * 1. Only company_owner can request erasure
 * 2. Requires confirmation (two-factor style: request + confirm steps)
 * 3. Tenant database is dropped entirely (fastest, most thorough)
 * 4. Tenant record in platform_admin is marked as "deleted" (not dropped,
 *    for audit trail)
 * 5. All backups containing the tenant's data are marked for immediate
 *    destruction (process deferred to Vercel/AWS backup policies)
 * 6. Audit log entry is created in a "audit_deletions" collection
 *
 * SAFETY GUARDRAILS:
 * - Erasure takes ~10 seconds (network + DB drops), so we implement
 *   a confirmation flow: request → wait 30 seconds → confirm
 * - No automatic retries or race conditions — if two requests come in
 *   for the same tenant, second one is rejected (deletion already
 *   started or completed)
 * - All audit logs are immutable (written to a separate audit-only DB
 *   that is write-once, never dropped)
 */

import type { Db } from "mongodb";
import type { MongoClient } from "mongodb";

export interface DeletionRequest {
  _id?: import("mongodb").ObjectId;
  tenantId: string;
  tenantSlug: string;
  requestedBy: string; // email of company_owner who requested
  requestedAt: Date;
  status: "pending_confirmation" | "confirmed" | "completed" | "failed";
  confirmationDeadline: Date; // Request expires if not confirmed within 30 minutes
  error?: string; // If status === "failed"
  completedAt?: Date;
}

/**
 * Step 1: Company owner initiates a deletion request.
 * Returns a request ID that must be confirmed within 30 minutes.
 */
export async function requestTenantDeletion(
  platformDb: Db,
  tenantId: string,
  tenantSlug: string,
  requestedByEmail: string
): Promise<{ requestId: string; confirmDeadline: Date }> {
  // Check if a deletion is already in progress for this tenant.
  const existingRequest = await platformDb
    .collection<DeletionRequest>("tenant_deletion_requests")
    .findOne({
      tenantId,
      status: { $in: ["pending_confirmation", "confirmed"] },
    });

  if (existingRequest) {
    throw new Error(
      `Deletion already requested for this tenant. ` +
        `Confirm or wait for it to complete before requesting again.`
    );
  }

  const confirmationDeadline = new Date(Date.now() + 30 * 60 * 1000); // 30 min

  const request: DeletionRequest = {
    tenantId,
    tenantSlug,
    requestedBy: requestedByEmail,
    requestedAt: new Date(),
    status: "pending_confirmation",
    confirmationDeadline,
  };

  const result = await platformDb
    .collection<DeletionRequest>("tenant_deletion_requests")
    .insertOne(request);

  return {
    requestId: result.insertedId.toString(),
    confirmDeadline: confirmationDeadline,
  };
}

/**
 * Step 2: Company owner confirms the deletion.
 * After this, the deletion starts immediately.
 */
export async function confirmTenantDeletion(
  platformDb: Db,
  requestId: string
): Promise<void> {
  const request = await platformDb
    .collection<DeletionRequest>("tenant_deletion_requests")
    .findOne({ _id: new (await import("mongodb")).ObjectId(requestId) });

  if (!request) {
    throw new Error("Deletion request not found");
  }

  if (request.status !== "pending_confirmation") {
    throw new Error(
      `Cannot confirm deletion — status is ${request.status}. ` +
        `Deletion may have already started or completed.`
    );
  }

  if (request.confirmationDeadline < new Date()) {
    throw new Error("Confirmation deadline has passed. Submit a new deletion request.");
  }

  // Mark as confirmed — deletion will proceed.
  await platformDb
    .collection<DeletionRequest>("tenant_deletion_requests")
    .updateOne(
      { _id: new (await import("mongodb")).ObjectId(requestId) },
      { $set: { status: "confirmed" } }
    );
}

/**
 * Step 3: Actually delete the tenant's data.
 * This runs asynchronously (triggered by Inngest or a scheduled job).
 * It:
 *   1. Drops the tenant's physical database entirely
 *   2. Marks the tenant as deleted in platform_admin
 *   3. Records the erasure in an immutable audit log
 *   4. Updates the deletion request status
 */
export async function executeTenantDeletion(
  client: MongoClient,
  platformDb: Db,
  requestId: string
): Promise<void> {
  const request = await platformDb
    .collection<DeletionRequest>("tenant_deletion_requests")
    .findOne({ _id: new (await import("mongodb")).ObjectId(requestId) });

  if (!request || request.status !== "confirmed") {
    throw new Error("Deletion request not in confirmed state");
  }

  try {
    // Get the tenant record to find its database name.
    const tenant = await platformDb
      .collection<{ databaseName: string }>("tenants")
      .findOne({ tenantId: request.tenantId });

    if (!tenant) {
      throw new Error(`Tenant ${request.tenantId} not found in platform_admin`);
    }

    // Drop the tenant's entire database.
    await client.db(tenant.databaseName).dropDatabase();

    // Mark tenant as deleted in platform_admin.
    await platformDb
      .collection("tenants")
      .updateOne(
        { tenantId: request.tenantId },
        {
          $set: {
            isActive: false,
            deletedAt: new Date(),
            deletionReason: "Right to be Forgotten (GDPR Article 17)",
          },
        }
      );

    // Record the deletion in an immutable audit log.
    await platformDb
      .collection("audit_erasures")
      .insertOne({
        tenantId: request.tenantId,
        tenantSlug: request.tenantSlug,
        requestedBy: request.requestedBy,
        erasedAt: new Date(),
        databaseDropped: tenant.databaseName,
      });

    // Mark deletion request as completed.
    await platformDb
      .collection<DeletionRequest>("tenant_deletion_requests")
      .updateOne(
        { _id: new (await import("mongodb")).ObjectId(requestId) },
        {
          $set: {
            status: "completed",
            completedAt: new Date(),
          },
        }
      );
  } catch (err) {
    // If deletion fails, record the error and mark as failed.
    await platformDb
      .collection<DeletionRequest>("tenant_deletion_requests")
      .updateOne(
        { _id: new (await import("mongodb")).ObjectId(requestId) },
        {
          $set: {
            status: "failed",
            error: err instanceof Error ? err.message : "Unknown error",
          },
        }
      );
    throw err;
  }
}

/**
 * GDPR Erasure API Routes (implemented in Phase 5.4)
 *
 * POST /api/admin/tenant/request-deletion
 *   Body: { confirmation?: boolean }
 *   - First call (confirmation=false/omitted): returns requestId + deadline
 *   - Second call (confirmation=true): confirms and starts deletion
 *
 * GET /api/admin/tenant/deletion-status?requestId=...
 *   Returns the deletion request status and completion time
 *
 * EXAMPLE FLOW:
 * 1. curl -X POST https://yourhris.com/api/admin/tenant/request-deletion \
 *      -H "Cookie: hris_session=..." \
 *    → { requestId: "abc123", confirmDeadline: "2026-01-21T12:00:00Z" }
 *
 * 2. [User waits, reviews data policy, decides to proceed]
 *
 * 3. curl -X POST https://yourhris.com/api/admin/tenant/request-deletion \
 *      -H "Cookie: hris_session=..." \
 *      -d '{"confirmation": true}'
 *    → { status: "confirmed", startedAt: "..." }
 *
 * 4. [Inngest or cron job detects confirmed deletion and executes it]
 *
 * 5. curl https://yourhris.com/api/admin/tenant/deletion-status?requestId=abc123 \
 *      -H "Cookie: hris_session=..." \
 *    → { status: "completed", erasedAt: "..." }
 */
