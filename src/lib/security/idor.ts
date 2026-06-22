/**
 * Phase 5.2 — IDOR (Insecure Direct Object Reference) Hardening
 * ===============================================================
 * IDOR is a class of authorization bypass where an attacker guesses or
 * iterates through object IDs (employee IDs, payroll record IDs, etc.)
 * and reads data they shouldn't have access to.
 *
 * Example: A regular employee calls GET /api/employees/EMP-00500, and
 * because the backend only checks "are you logged in?" (not "are you
 * allowed to see THIS employee?"), they read the CEO's salary.
 *
 * DEFENSE:
 * For EVERY resource endpoint that takes an ID parameter, before
 * returning the resource, check:
 *   1. Does the resource exist?
 *   2. Is the requester authorized to see this SPECIFIC resource?
 *      (not just "is your role hr_admin", but "are you the department
 *       hr_admin for THIS employee's department")
 *   3. Do not leak information via HTTP status codes (404 vs 403 both
 *      leak "does this exist", so use 403 for both "doesn't exist"
 *      and "not authorized")
 *
 * This module provides helpers to enforce consistent authorization
 * across all endpoints. Every route that returns a single record must
 * call one of these before returning.
 */

import type { EmployeeDocument } from "@/lib/db/employee-schema";
import type { RequesterAbac } from "@/lib/rbac/field-level-security";
import { canViewSensitiveFields } from "@/lib/rbac/field-level-security";

export class IdorError extends Error {
  constructor(public readonly statusCode: number = 403) {
    super("Not authorized to access this resource");
    this.name = "IdorError";
  }
}

/**
 * Verify that a requester is authorized to READ (view) an employee record.
 *
 * Rules match Phase 3's canViewSensitiveFields but applied more broadly:
 *   - company_owner can see any employee in their tenant
 *   - hr_admin can see employees in their own department
 *   - manager can see their own direct reports
 *   - employee can see only themselves
 *
 * Returns true if authorized, throws IdorError if not.
 * Use the returned boolean to decide what fields to include in the
 * response (via the same pattern as Phase 3's employee detail route).
 */
export function authorizeEmployeeRead(
  requester: RequesterAbac,
  targetEmployee: {
    employeeId: string;
    department: string | null;
    managerId: string | null;
  }
): { canView: boolean; canViewSensitive: boolean } {
  // company_owner sees everything.
  if (requester.role === "company_owner") {
    return { canView: true, canViewSensitive: true };
  }

  // Self-view: everyone can see their own record.
  if (requester.employeeId === targetEmployee.employeeId) {
    return { canView: true, canViewSensitive: true };
  }

  // hr_admin can see employees in their department.
  if (requester.role === "hr_admin") {
    if (
      requester.department !== null &&
      requester.department === targetEmployee.department
    ) {
      // Can view, but sensitive field visibility depends on
      // sensitiveFieldsRestricted flag (handled by RBAC layer).
      return {
        canView: true,
        canViewSensitive: !requester.sensitiveFieldsRestricted,
      };
    }
    // Not in their department — deny access entirely.
    throw new IdorError();
  }

  // manager can see direct reports.
  if (requester.role === "manager") {
    if (requester.directReportIds.includes(targetEmployee.employeeId)) {
      return {
        canView: true,
        canViewSensitive: !requester.sensitiveFieldsRestricted,
      };
    }
    // Not a direct report — deny access entirely.
    throw new IdorError();
  }

  // Plain employee role: no cross-employee visibility.
  throw new IdorError();
}

/**
 * Verify that a requester is authorized to WRITE (modify) an employee record.
 *
 * More restrictive than read authorization:
 *   - company_owner can write any employee (except: cannot demote themselves)
 *   - hr_admin can write employees in their own department
 *   - manager can write their own direct reports (limited fields only)
 *   - employee cannot write anyone (not even themselves — personal data
 *     changes go through a separate request/approval flow)
 */
export function authorizeEmployeeWrite(
  requester: RequesterAbac,
  targetEmployee: {
    employeeId: string;
    department: string | null;
  },
  writeScope: "full" | "limited"
): boolean {
  if (requester.role === "company_owner") {
    return true;
  }

  if (requester.role === "hr_admin") {
    return (
      requester.department !== null &&
      requester.department === targetEmployee.department &&
      writeScope === "limited"
    );
  }

  if (requester.role === "manager") {
    return (
      requester.directReportIds.includes(targetEmployee.employeeId) &&
      writeScope === "limited"
    );
  }

  return false;
}

/**
 * Verify that a requester is authorized to DELETE (erase) an employee record.
 *
 * Only company_owner can delete employees (and only if the employee is
 * already terminated, not an active employee).
 *
 * Note: This is soft-delete (marking isActive=false) or hard-delete?
 * For GDPR compliance, if the employee requests erasure (Right to be
 * Forgotten), use full hard-delete. For normal termination, use soft-delete
 * for audit trail preservation.
 */
export function authorizeEmployeeDelete(
  requester: RequesterAbac,
  targetEmployee: { employeeId: string; status: string | null }
): boolean {
  if (requester.role === "company_owner") {
    // Can delete, but only if already terminated (or soft-deleted already).
    return targetEmployee.status === "terminated";
  }

  return false;
}

/**
 * Verify that a requester is authorized to READ payroll records.
 *
 * Payroll is sensitive — only company_owner can view.
 */
export function authorizePayrollRead(requester: RequesterAbac): boolean {
  return requester.role === "company_owner";
}

/**
 * Explicit authorization helper for audit logs, ensuring company_owner
 * is the only role that can view them.
 */
export function authorizeAuditLogRead(requester: RequesterAbac): boolean {
  return requester.role === "company_owner";
}

/**
 * Exhaustive example of how a route should use IDOR checks:
 *
 * ```
 * export async function GET(req, { params }) {
 *   const context = getTenantRequestContext();
 *   const abac = await getRequesterAbac();
 *   const tenantDb = await getTenantDb(context.tenantId);
 *
 *   const employee = await tenantDb.collection("employees")
 *     .findOne({ employeeId: params.employeeId });
 *   if (!employee) throw new IdorError(); // Both "not found" and "denied"
 *
 *   // Check authorization BEFORE reading any data
 *   const auth = authorizeEmployeeRead(abac, employee);
 *   if (!auth.canView) throw new IdorError();
 *
 *   // Return response with conditional sensitive fields
 *   return NextResponse.json({
 *     employeeId: employee.employeeId,
 *     fullName: employee.fullName,
 *     ...(auth.canViewSensitive ? { compensation: employee.compensation } : {}),
 *   });
 * }
 * ```
 */
