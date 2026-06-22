/**
 * Phase 2.2 — Request Context Helper
 * ======================================
 * API routes call this instead of reading `x-tenant-id` / `x-user-id` /
 * `x-user-role` headers directly. Centralizing this means:
 *   1. One place validates the headers actually exist (middleware should
 *      have always set them for any non-public route, but route handlers
 *      should never silently proceed with `undefined` as if it were a
 *      valid tenant ID).
 *   2. If the header names ever change, there's one file to update instead
 *      of grep-and-replace across every route handler.
 */

import { headers, cookies } from "next/headers";
import type { EmployeeRole, EmployeeTokenClaims } from "@/types/jwt";
import { verifyToken, TokenVerificationError } from "@/lib/auth/jwt";
import { AUTH_COOKIE_NAME } from "@/lib/auth/cookies";
import type { RequesterAbac } from "@/lib/rbac/field-level-security";

export class MissingRequestContextError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MissingRequestContextError";
  }
}

export interface TenantRequestContext {
  tenantId: string;
  userId: string;
  role: "company_owner" | EmployeeRole;
}

export interface SuperAdminRequestContext {
  userId: string;
  role: "super_admin";
}

/**
 * Reads tenant-scoped request context (tenantId, userId, role) as set by
 * middleware.ts. Throws if any are missing — this should be IMPOSSIBLE for
 * any route reached past middleware on a tenant subdomain, so a thrown
 * error here indicates either a middleware bypass (matcher misconfigured)
 * or a route being called in a context it shouldn't be (e.g. directly
 * during local testing without going through middleware).
 */
export function getTenantRequestContext(): TenantRequestContext {
  const headerList = headers();
  const tenantId = headerList.get("x-tenant-id");
  const userId = headerList.get("x-user-id");
  const role = headerList.get("x-user-role");

  if (!tenantId || !userId || !role) {
    throw new MissingRequestContextError(
      "Tenant request context is missing required headers. This route " +
        "must be accessed through middleware.ts, which injects " +
        "x-tenant-id/x-user-id/x-user-role after JWT verification. If " +
        "you're hitting this in local testing, ensure middleware ran."
    );
  }

  if (role !== "company_owner" && role !== "hr_admin" && role !== "manager" && role !== "employee") {
    throw new MissingRequestContextError(`Unrecognized role in context: ${role}`);
  }

  return { tenantId, userId, role };
}

export function getSuperAdminRequestContext(): SuperAdminRequestContext {
  const headerList = headers();
  const userId = headerList.get("x-user-id");
  const role = headerList.get("x-user-role");

  if (!userId || role !== "super_admin") {
    throw new MissingRequestContextError(
      "Super admin request context is missing or invalid. This route " +
        "must be accessed through middleware.ts on the super-admin portal."
    );
  }

  return { userId, role: "super_admin" };
}

/**
 * Returns the full ABAC attribute set (department, directReportIds,
 * sensitiveFieldsRestricted, etc) needed for field-level RBAC decisions
 * (src/lib/rbac/field-level-security.ts).
 *
 * WHY THIS RE-VERIFIES THE JWT INSTEAD OF READING MORE HEADERS:
 * middleware.ts deliberately injects only THREE headers
 * (x-tenant-id/x-user-id/x-user-role) into every single request, because
 * most routes don't need ABAC attributes at all and stuffing
 * department/directReportIds/etc into headers on every request would be
 * unnecessary overhead for the common case. Routes that DO need
 * fine-grained ABAC (like the employees list/detail routes enforcing
 * Phase 3.3's compensation visibility rules) call this instead, which
 * re-verifies the same cookie middleware already validated. The
 * signature check here is cheap (public-key verify, no DB call) and
 * keeps the "what can this requester see" decision driven by the same
 * source of truth (the signed token) rather than a second, separately-
 * trusted header channel that could drift out of sync with the token.
 *
 * For company_owner tokens, returns an ABAC shape with full-access
 * defaults (no department/directReport scoping applies to owners) —
 * see field-level-security.ts's canViewSensitiveFields, which already
 * special-cases `role === "company_owner"` to always return true
 * regardless of these placeholder values.
 */
export async function getRequesterAbac(): Promise<RequesterAbac> {
  const cookieStore = cookies();
  const token = cookieStore.get(AUTH_COOKIE_NAME)?.value;

  if (!token) {
    throw new MissingRequestContextError(
      "No session cookie present when resolving ABAC attributes."
    );
  }

  try {
    const claims = await verifyToken(token, "tenant-portal");

    if (claims.tokenType === "company_owner") {
      return {
        role: "company_owner",
        employeeId: claims.sub,
        department: null,
        directReportIds: [],
        sensitiveFieldsRestricted: false,
      };
    }

    if (claims.tokenType === "employee") {
      const employeeClaims = claims as EmployeeTokenClaims;
      return {
        role: employeeClaims.role,
        employeeId: employeeClaims.abac.employeeId,
        department: employeeClaims.abac.department,
        directReportIds: employeeClaims.abac.directReportIds,
        sensitiveFieldsRestricted: employeeClaims.abac.sensitiveFieldsRestricted,
      };
    }

    throw new MissingRequestContextError(
      "Token is not a tenant-scoped persona; cannot resolve ABAC attributes."
    );
  } catch (err) {
    if (err instanceof TokenVerificationError) {
      throw new MissingRequestContextError(`Invalid session: ${err.reason}`);
    }
    throw err;
  }
}
