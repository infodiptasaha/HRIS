/**
 * Phase 5.5 — GDPR Right to be Forgotten API
 * =============================================
 * POST /api/admin/tenant/request-deletion
 *
 * Two-step deletion process:
 * 1. First request (no body or confirmation=false):
 *    Returns a request ID and confirmation deadline (30 minutes)
 * 2. Second request (confirmation=true):
 *    Confirms deletion and triggers async execution
 */

import { NextResponse, type NextRequest } from "next/server";
import { getTenantRequestContext, MissingRequestContextError } from "@/lib/auth/request-context";
import { getTenantDb } from "@/lib/db/connection";
import {
  requestTenantDeletion,
  confirmTenantDeletion,
} from "@/lib/security/gdpr";

export async function POST(req: NextRequest) {
  let context;
  try {
    context = getTenantRequestContext();
  } catch (err) {
    if (err instanceof MissingRequestContextError) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    throw err;
  }

  // Only company_owner can request deletion.
  if (context.role !== "company_owner") {
    return NextResponse.json(
      { error: "Only company owners can request tenant deletion" },
      { status: 403 }
    );
  }

  let body: { confirmation?: boolean; requestId?: string };
  try {
    body = await req.json();
  } catch {
    body = {};
  }

  const platformDb = await getTenantDb("platform_admin");
  const tenantDb = await getTenantDb(context.tenantId);

  // Step 1: Request deletion.
  if (!body.confirmation) {
    try {
      const tenant = await platformDb
        .collection("tenants")
        .findOne({ tenantId: context.tenantId });

      if (!tenant) {
        return NextResponse.json(
          { error: "Tenant not found" },
          { status: 404 }
        );
      }

      const { requestId, confirmDeadline } = await requestTenantDeletion(
        platformDb,
        context.tenantId,
        tenant.slug,
        context.userId // This should be the user's email in a real system
      );

      return NextResponse.json({
        success: true,
        phase: "request_created",
        requestId,
        confirmDeadline,
        message:
          "Deletion request created. You have 30 minutes to confirm. " +
          "Call this endpoint again with confirmation=true to proceed.",
      });
    } catch (err) {
      console.error("[delete-tenant] Request failed:", err);
      return NextResponse.json(
        {
          error:
            err instanceof Error ? err.message : "Failed to create deletion request",
        },
        { status: 400 }
      );
    }
  }

  // Step 2: Confirm deletion.
  if (body.confirmation && body.requestId) {
    try {
      await confirmTenantDeletion(platformDb, body.requestId);

      return NextResponse.json({
        success: true,
        phase: "deletion_confirmed",
        requestId: body.requestId,
        message:
          "Deletion confirmed. Data will be erased within 60 seconds. " +
          "This action is irreversible.",
      });
    } catch (err) {
      console.error("[delete-tenant] Confirmation failed:", err);
      return NextResponse.json(
        {
          error:
            err instanceof Error ? err.message : "Failed to confirm deletion",
        },
        { status: 400 }
      );
    }
  }

  return NextResponse.json(
    {
      error: "Invalid request. Either confirmation=true with requestId, or omit confirmation for initial request.",
    },
    { status: 400 }
  );
}
