/**
 * Phase 3.3 — Single Employee Detail with Field-Level RBAC
 * ==============================================================
 * GET /api/employees/[employeeId]
 *
 * Unlike the directory listing (which silently redacts sensitive fields
 * per-row), this detail route makes the authorization decision explicit:
 * if the requester isn't authorized to see this employee's sensitive
 * fields, the response simply omits them (200 with a redacted document),
 * matching the directory's behavior for consistency — a 403 would
 * actually leak MORE information (confirming the employee exists and has
 * sensitive data the requester isn't allowed to see) than a silently
 * redacted 200 response does. This is a deliberate choice: the absence of
 * `currentCompensation` in a 200 response is indistinguishable from "this
 * employee has no compensation set," whereas a 403 unambiguously says
 * "this employee exists and you're being blocked," which is itself
 * sensitive information about org structure in some compliance contexts.
 */

import { NextResponse } from "next/server";
import { getTenantDb } from "@/lib/db/connection";
import {
  getTenantRequestContext,
  getRequesterAbac,
  MissingRequestContextError,
} from "@/lib/auth/request-context";
import { canViewSensitiveFields } from "@/lib/rbac/field-level-security";
import type { EmployeeDocument } from "@/lib/db/employee-schema";

export const dynamic = "force-dynamic";

export async function GET(
  _req: Request,
  { params }: { params: { employeeId: string } }
) {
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

  const tenantDb = await getTenantDb(context.tenantId);

  const employee = await tenantDb
    .collection<EmployeeDocument>("employees")
    .findOne({ employeeId: params.employeeId }, { projection: { passwordHash: 0 } });

  if (!employee) {
    return NextResponse.json({ error: "Employee not found" }, { status: 404 });
  }

  const isAuthorized = canViewSensitiveFields(abac, {
    employeeId: employee.employeeId,
    department: employee.department,
  });

  return NextResponse.json({
    id: employee._id?.toString(),
    employeeId: employee.employeeId,
    fullName: employee.fullName,
    email: employee.email,
    role: employee.role,
    department: employee.department,
    jobTitle: employee.jobTitle,
    managerId: employee.managerId,
    employment: employee.employment,
    // Sensitive fields, gated by the SAME canViewSensitiveFields check
    // used in the directory listing — one rule, applied consistently,
    // not two independently-maintained authorization paths that could
    // drift out of sync.
    ...(isAuthorized
      ? {
          currentCompensation: employee.currentCompensation,
          compensationHistory: employee.compensationHistory,
          pii: employee.pii,
        }
      : {}),
  });
}
