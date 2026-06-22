/**
 * Phase 3.3 — Employee Directory with Field-Level RBAC
 * =========================================================
 * GET /api/employees
 *
 * Extends the Phase 2 sample route with real field-level security: the
 * MongoDB projection sent to the database is computed from the
 * requester's role/ABAC BEFORE the query runs, so sensitive fields
 * (compensation, certain PII) are never fetched from MongoDB at all for
 * an unauthorized requester — see src/lib/rbac/field-level-security.ts
 * for the full design rationale.
 */

import { NextResponse } from "next/server";
import { getTenantDb } from "@/lib/db/connection";
import {
  getTenantRequestContext,
  getRequesterAbac,
  MissingRequestContextError,
} from "@/lib/auth/request-context";
import { buildListQueryProjection, canViewSensitiveFields } from "@/lib/rbac/field-level-security";
import type { EmployeeDocument } from "@/lib/db/employee-schema";

export const dynamic = "force-dynamic";

export async function GET() {
  let context;
  let abac;
  try {
    context = getTenantRequestContext();
    abac = await getRequesterAbac();
  } catch (err) {
    if (err instanceof MissingRequestContextError) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    throw err;
  }

  // THIS is the dynamic database-switching pattern: `context.tenantId` was
  // resolved by middleware.ts from a verified JWT claim, then carried here
  // via the `x-tenant-id` header. Equivalent in effect to
  // `client.db(req.headers.get('x-tenant-id'))`, with the added guarantee
  // that the value can never be attacker-controlled (middleware strips and
  // re-sets this exact header — see middleware.ts's CRITICAL SECURITY
  // INVARIANT comment).
  const tenantDb = await getTenantDb(context.tenantId);

  // Field-level RBAC: the projection EXCLUDES sensitive fields entirely
  // for a plain "employee" role. hr_admin/manager/company_owner may see
  // sensitive fields for SOME rows (scoped further below by department/
  // directReportIds), so their projection is unrestricted at the query
  // level — but see the per-row redaction pass below, which still
  // enforces per-document visibility for hr_admin/manager since a single
  // directory listing can span MULTIPLE departments/teams at once.
  const projection = buildListQueryProjection(abac);

  const employees = await tenantDb
    .collection<EmployeeDocument>("employees")
    .find({ isActive: true }, { projection, limit: 50 })
    .toArray();

  return NextResponse.json({
    tenantId: context.tenantId,
    requestedBy: { userId: context.userId, role: context.role },
    count: employees.length,
    employees: employees.map((e) => {
      const isAuthorizedForThisRow = canViewSensitiveFields(abac, {
        employeeId: e.employeeId,
        department: e.department,
      });

      return {
        id: e._id?.toString(),
        employeeId: e.employeeId,
        fullName: e.fullName,
        email: e.email,
        role: e.role,
        department: e.department,
        jobTitle: e.jobTitle,
        // Per-row redaction: even though the query-level projection above
        // may have FETCHED compensation for this employee (e.g. an
        // hr_admin's projection includes it), it's only included in the
        // response if this SPECIFIC row passes the ABAC check —
        // belt-and-suspenders against a directory spanning multiple
        // departments where the projection alone can't distinguish rows.
        ...(isAuthorizedForThisRow
          ? { currentCompensation: e.currentCompensation }
          : {}),
      };
    }),
  });
}
