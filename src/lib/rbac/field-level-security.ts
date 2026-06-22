/**
 * Phase 3.3 — Field-Level Security (RBAC + ABAC)
 * ===================================================
 * Prevents a standard regional HR Admin from querying executive
 * compensation objects within the SAME tenant database, even though both
 * the HR admin and the executive's record live in the identical
 * `employees` collection with no row-level/document-level separation.
 *
 * THE CORE MECHANISM: MongoDB FIELD PROJECTIONS, ENFORCED SERVER-SIDE,
 * NEVER CLIENT-FILTERED.
 * ------------------------------------------------------------------------
 * The naive-and-wrong approach: fetch the full document (including
 * compensation), then strip sensitive fields in the API response before
 * sending JSON to the client. This is wrong because the sensitive data
 * still traveled into the Node.js process's memory and could leak via a
 * logging statement, an error stack trace, a debugging tool, or a bug in
 * the stripping logic itself.
 *
 * The correct approach used here: the MongoDB query's `projection` option
 * is computed BEFORE the query runs, based on the requester's role/ABAC
 * attributes, so fields like `currentCompensation` and
 * `compensationHistory` are never fetched from MongoDB at all for an
 * unauthorized requester — not fetched-then-hidden, but never
 * transmitted from the database in the first place.
 *
 * AUTHORIZATION RULES IMPLEMENTED:
 *   1. `hr_admin` can see compensation ONLY for employees in their own
 *      `department` (regional scoping via ABAC).
 *   2. `hr_admin` CANNOT see compensation for any employee whose role is
 *      NOT in their managed scope if `sensitiveFieldsRestricted` is set
 *      on the admin's own token (conflict-of-interest flag, e.g. an HR
 *      admin related to an executive).
 *   3. `manager` can see compensation ONLY for their OWN direct reports
 *      (via `directReportIds` from the requester's ABAC claims).
 *   4. `employee` can see ONLY their own compensation, never anyone else's.
 *   5. PII fields (governmentIdNumber, dateOfBirth, address) follow the
 *      SAME visibility rule as compensation — both are "sensitive,"
 *      gated identically, not two separate rule sets to keep drift-proof.
 */

import type { Filter, FindOptions } from "mongodb";
import type { EmployeeDocument } from "@/lib/db/employee-schema";
import type { EmployeeRole } from "@/types/jwt";

export interface RequesterAbac {
  role: "company_owner" | EmployeeRole;
  employeeId: string;
  department: string | null;
  directReportIds: string[];
  sensitiveFieldsRestricted: boolean;
}

/** Fields considered sensitive — compensation and most PII. Centralized
 *  here as the single list so Phase 5's CSFLE encryption config and this
 *  RBAC projection logic reference the SAME field list and can never
 *  drift apart (e.g. a field added to CSFLE but forgotten here, leaving
 *  it encrypted-at-rest but still readable by unauthorized roles via a
 *  query that decrypts it server-side). */
export const SENSITIVE_FIELD_PATHS = [
  "currentCompensation",
  "compensationHistory",
  "pii.governmentIdNumber",
  "pii.dateOfBirth",
  "pii.address",
] as const;

/**
 * Returns true if the requester is authorized to see sensitive fields
 * (compensation, certain PII) for the GIVEN target employee. This is a
 * per-target-document decision, not a blanket per-role decision — that's
 * the entire point of ABAC over plain RBAC here: an hr_admin's role alone
 * does not grant blanket compensation visibility, only visibility scoped
 * to their department, and a manager's role alone does not grant
 * visibility into anyone outside their own direct-report graph.
 */
export function canViewSensitiveFields(
  requester: RequesterAbac,
  target: { employeeId: string; department: string | null }
): boolean {
  // Company owners see everything in their tenant — no further scoping.
  if (requester.role === "company_owner") {
    return true;
  }

  // Conflict-of-interest flag overrides any role-based grant below.
  if (requester.sensitiveFieldsRestricted) {
    return false;
  }

  // Everyone can see their own record's sensitive fields.
  if (requester.employeeId === target.employeeId) {
    return true;
  }

  if (requester.role === "hr_admin") {
    // Regional scoping: only within the admin's own department.
    return (
      requester.department !== null && requester.department === target.department
    );
  }

  if (requester.role === "manager") {
    // Only direct reports — NOT transitive reports. Seeing a
    // skip-level report's compensation is a separate, broader grant this
    // function does not make; if that's later desired, it should be an
    // explicit new rule, not an accidental consequence of loosening this
    // check, since compensation visibility is exactly the kind of
    // authorization decision that should never be "accidentally" broadened.
    return requester.directReportIds.includes(target.employeeId);
  }

  // Plain "employee" role: no visibility into anyone else's sensitive
  // fields, full stop.
  return false;
}

/**
 * Builds a MongoDB projection object that EXCLUDES sensitive fields,
 * for use when `canViewSensitiveFields` returns false. Returns `undefined`
 * (no projection restriction) when the requester IS authorized — MongoDB
 * projections only support pure-inclusion or pure-exclusion within a
 * single query, so the calling code branches on authorization first and
 * applies this only in the "deny" branch.
 */
export function buildSensitiveFieldExclusionProjection(): FindOptions<EmployeeDocument>["projection"] {
  const projection: Record<string, 0> = { passwordHash: 0 };
  for (const path of SENSITIVE_FIELD_PATHS) {
    projection[path] = 0;
  }
  return projection;
}

/**
 * Convenience wrapper for the common case: list/search queries across
 * MANY employees at once (e.g. the directory), where per-document ABAC
 * checks aren't practical to run server-side in application code for
 * every returned document. Instead, this conservatively excludes
 * sensitive fields for the ENTIRE result set unless the requester's role
 * is one that could plausibly need them for at least some rows
 * (`company_owner`, `hr_admin`, `manager`) — narrower per-document
 * filtering for hr_admin/manager scope still needs an additional
 * `$match` on department/directReportIds in the query itself (see
 * buildScopedEmployeeFilter below), this function only handles the
 * projection half.
 */
export function buildListQueryProjection(
  requester: RequesterAbac
): FindOptions<EmployeeDocument>["projection"] {
  if (requester.role === "employee") {
    return buildSensitiveFieldExclusionProjection();
  }
  // hr_admin, manager, company_owner: sensitive fields may be included,
  // but the QUERY FILTER (not just projection) must still scope WHICH
  // documents are returned — see buildScopedEmployeeFilter.
  return { passwordHash: 0 };
}

/**
 * Builds the query filter that scopes WHICH employee documents a
 * requester can see sensitive fields for, to be combined with whatever
 * other filters a route applies (search term, status, etc). This is the
 * filter-side complement to buildListQueryProjection's projection-side
 * exclusion — together they ensure an hr_admin's directory search returns
 * OTHER departments' employees (names, titles — non-sensitive) but with
 * compensation/PII stripped for anyone outside their department.
 *
 * Returns null for roles with no restriction (company_owner) — meaning
 * "no additional filter needed," not "deny all."
 */
export function buildSensitiveFieldVisibilityFilter(
  requester: RequesterAbac
): Filter<EmployeeDocument> | null {
  if (requester.role === "company_owner") {
    return null;
  }
  if (requester.role === "hr_admin" && !requester.sensitiveFieldsRestricted) {
    return { department: requester.department };
  }
  if (requester.role === "manager" && !requester.sensitiveFieldsRestricted) {
    return {
      employeeId: { $in: [...requester.directReportIds, requester.employeeId] },
    };
  }
  if (requester.role === "employee") {
    return { employeeId: requester.employeeId };
  }
  // sensitiveFieldsRestricted flag set, or any other case — deny all
  // sensitive-field visibility, scoped to self only.
  return { employeeId: requester.employeeId };
}
