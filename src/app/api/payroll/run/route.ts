/**
 * Phase 4 — Trigger Payroll Processing
 * =====================================
 * POST /api/payroll/run
 *
 * Company admin triggers a payroll run for a given month. This endpoint:
 *   1. Validates the requester is authorized (company_owner only)
 *   2. Emits the "hris/payroll.requested" event to Inngest
 *   3. Returns immediately (non-blocking — Inngest runs the actual processing)
 *
 * Inngest then:
 *   1. Triggers orchestratePayrollRun (fetches employees, chunks batches)
 *   2. Emits N "hris/payroll.process_batch" events (one per batch)
 *   3. Each batch function runs independently with transaction support
 *   4. All results are tracked in the audit log
 *
 * AUTHORIZATION: Only company owners can trigger payroll, preventing
 * a rogue employee or hr_admin from accidentally running payroll twice
 * or with wrong parameters.
 */

import { NextResponse, type NextRequest } from "next/server";
import { getTenantRequestContext, MissingRequestContextError } from "@/lib/auth/request-context";
import { inngest } from "@/inngest/client";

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

  // Only company owners can trigger payroll — it's a high-impact operation.
  if (context.role !== "company_owner") {
    return NextResponse.json(
      { error: "Only company owners can trigger payroll runs" },
      { status: 403 }
    );
  }

  let body: { month?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }

  const { month } = body;
  if (!month) {
    return NextResponse.json(
      { error: "month parameter is required (ISO YYYY-MM format)" },
      { status: 400 }
    );
  }

  // Validate the month format is YYYY-MM.
  if (!/^\d{4}-\d{2}$/.test(month)) {
    return NextResponse.json(
      { error: "month must be in YYYY-MM format (e.g., 2026-01)" },
      { status: 400 }
    );
  }

  const monthDate = new Date(`${month}-01`);
  if (isNaN(monthDate.getTime())) {
    return NextResponse.json(
      { error: "Invalid month provided" },
      { status: 400 }
    );
  }

  try {
    // Emit the orchestration event — Inngest takes it from here.
    const result = await inngest.send({
      name: "hris/payroll.requested",
      data: {
        tenantId: context.tenantId,
        month: monthDate.toISOString(),
      },
    });

    return NextResponse.json({
      success: true,
      message: "Payroll processing initiated",
      eventId: result.ids?.[0],
      month,
      note: "Processing happens asynchronously via Inngest. Check the audit logs for progress.",
    });
  } catch (err) {
    console.error("[payroll/run] Inngest event emission failed:", err);
    return NextResponse.json(
      { error: "Failed to trigger payroll processing" },
      { status: 500 }
    );
  }
}
