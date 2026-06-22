/**
 * Phase 4 — Payroll Audit Log Viewer
 * ====================================
 * GET /api/payroll/audit-logs?periodKey=2026-01
 *
 * Lists the audit log entries for payroll runs — when they started,
 * how many batches were processed, and whether they completed or failed.
 *
 * Useful for:
 *   - Confirming a payroll run completed successfully
 *   - Checking progress on a currently-running payroll
 *   - Debugging failed batches (seeing which batch numbers failed)
 *
 * AUTHORIZATION: Company owner only (same as triggering payroll) —
 * payroll records contain compensation data, so read access is restricted.
 */

import { NextResponse, type NextRequest } from "next/server";
import { getTenantDb } from "@/lib/db/connection";
import { getTenantRequestContext, MissingRequestContextError } from "@/lib/auth/request-context";
import type { PayrollAuditLog } from "@/lib/payroll/processor";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  let context;
  try {
    context = getTenantRequestContext();
  } catch (err) {
    if (err instanceof MissingRequestContextError) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    throw err;
  }

  if (context.role !== "company_owner") {
    return NextResponse.json(
      { error: "Only company owners can view payroll audit logs" },
      { status: 403 }
    );
  }

  const tenantDb = await getTenantDb(context.tenantId);

  const periodKey = req.nextUrl.searchParams.get("periodKey");
  const filter: Record<string, unknown> = { tenantId: context.tenantId };
  if (periodKey) {
    filter.periodKey = periodKey;
  }

  const logs = await tenantDb
    .collection<PayrollAuditLog>("payroll_audit_logs")
    .find(filter)
    .sort({ createdAt: -1 })
    .limit(100)
    .toArray();

  return NextResponse.json({
    tenantId: context.tenantId,
    periodKey: periodKey ?? null,
    logs: logs.map((log) => ({
      id: log._id?.toString(),
      action: log.action,
      periodKey: log.periodKey,
      batchNumber: log.batchNumber,
      employeesProcessed: log.employeesProcessed,
      errorMessage: log.errorMessage,
      createdAt: log.createdAt,
    })),
  });
}
