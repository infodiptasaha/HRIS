/**
 * Phase 2.3 — JWT Payload Structures
 * =====================================
 * Three distinct token shapes for the three personas this platform serves.
 * They are intentionally NOT a single unified "User" type with optional
 * fields — each persona has a fundamentally different trust boundary and
 * claim set, and collapsing them into one loosely-typed shape is exactly
 * how privilege-escalation bugs creep in (e.g. a code path that checks
 * `payload.role === 'admin'` without also checking which KIND of admin).
 *
 * All three share a common base (`BaseTokenClaims`) carrying standard JWT
 * registered claims (iss, aud, exp, iat, sub) plus a `tokenType` discriminant
 * that middleware and API routes switch on.
 */

// ─── Standard JWT registered claims (RFC 7519) ────────────────────────────

export interface BaseTokenClaims {
  /** Subject — the user's unique ID within their respective collection */
  sub: string;
  /** Issuer — always the platform's own identifier, prevents token confusion
   *  with tokens from a different issuer/system */
  iss: string;
  /** Audience — which portal this token is valid for. Checked by middleware
   *  against the portal being accessed; a super-admin token presented at
   *  a tenant subdomain has the WRONG audience and is rejected outright,
   *  independent of signature validity. */
  aud: "super-admin-portal" | "tenant-portal";
  /** Issued-at, Unix seconds */
  iat: number;
  /** Expiry, Unix seconds */
  exp: number;
  /** Discriminant used by application code to narrow the union type */
  tokenType: "super_admin" | "company_owner" | "employee";
}

// ─── Persona 1: Global Super Admin ─────────────────────────────────────────
//
// Manages tenants across the ENTIRE platform: billing, provisioning,
// suspension, platform-wide analytics. Has NO tenantId — by design, a
// super admin token carries no tenant scope at all, because super admins
// operate at the platform_admin level, not inside any single tenant
// database. If a super admin needs to inspect a specific tenant's data
// (e.g. for support), that requires a SEPARATE, explicitly-logged
// impersonation flow — never silent reuse of this token against a tenant db.

export interface SuperAdminTokenClaims extends BaseTokenClaims {
  tokenType: "super_admin";
  aud: "super-admin-portal";
  email: string;
  fullName: string;
  /** Coarse permission set for platform operations. Kept as an explicit
   *  array (not implied by role alone) so individual platform capabilities
   *  can be revoked without minting a new "role". */
  permissions: Array<
    | "tenants:create"
    | "tenants:suspend"
    | "tenants:delete"
    | "billing:manage"
    | "platform:view_analytics"
  >;
}

// ─── Persona 2: Company Owner (Tenant Administrator) ───────────────────────
//
// Manages configuration for ONE specific tenant. Always carries a
// `tenantId` claim — this is the claim middleware cross-checks against the
// request's subdomain on every single request (see middleware.ts). A
// Company Owner token is scoped to exactly one tenant database and can
// never be replayed against another tenant's subdomain even though the
// signature remains valid (subdomain mismatch causes rejection, not a
// signature failure — see Phase 2.1 design notes in middleware.ts).

export interface CompanyOwnerTokenClaims extends BaseTokenClaims {
  tokenType: "company_owner";
  aud: "tenant-portal";
  /** Which tenant database this token is scoped to — e.g. "tenant_acme_corp" */
  tenantId: string;
  /** The tenant's slug/subdomain, redundant with tenantId but kept
   *  separately so middleware can compare against the URL host without
   *  needing to know the tenantId -> slug derivation rule */
  tenantSlug: string;
  email: string;
  fullName: string;
  role: "company_owner";
}

// ─── Persona 3: Standard Admin / Employee ──────────────────────────────────
//
// Operates under strict hierarchical RBAC/ABAC limits WITHIN a tenant.
// Also carries `tenantId` + `tenantSlug` (same cross-tenant defense as
// Company Owner), plus a `role` that determines coarse RBAC, and `abac`
// attributes that allow fine-grained, data-shape-aware authorization
// decisions (e.g. "HR admin for region X can see employees in region X * but not executive compensation regardless of region" — see Phase 3.3).

export type EmployeeRole = "hr_admin" | "manager" | "employee";

export interface EmployeeTokenClaims extends BaseTokenClaims {
  tokenType: "employee";
  aud: "tenant-portal";
  tenantId: string;
  tenantSlug: string;
  email: string;
  fullName: string;
  role: EmployeeRole;
  /** Attribute-Based Access Control attributes. These travel WITH the
   *  token (rather than being re-fetched per-request) so authorization
   *  decisions are fast and don't require an extra DB round-trip on every
   *  request — at the cost of staleness until the token is refreshed.
   *  Tokens are short-lived (see jwt.ts ACCESS_TOKEN_TTL) specifically to
   *  bound how stale these can get. */
  abac: {
    /** The employee's own document _id in the tenant's employees collection */
    employeeId: string;
    /** Department/region scoping — which records this role can see */
    department: string | null;
    /** Direct reports' employeeIds, used for manager-scoped queries
     *  (e.g. "show me leave requests for MY team") without a $graphLookup
     *  on every request */
    directReportIds: string[];
    /** Explicit deny-list for highly sensitive field categories, checked
     *  in addition to role — e.g. a manager who is also flagged here
     *  cannot see compensation even for their own direct reports, useful
     *  for conflict-of-interest cases (a manager related to a report) */
    sensitiveFieldsRestricted: boolean;
  };
}

// ─── Discriminated union — the type application code actually uses ────────

export type TokenClaims =
  | SuperAdminTokenClaims
  | CompanyOwnerTokenClaims
  | EmployeeTokenClaims;

// ─── Type guards ────────────────────────────────────────────────────────────

export function isSuperAdminToken(
  claims: TokenClaims
): claims is SuperAdminTokenClaims {
  return claims.tokenType === "super_admin";
}

export function isCompanyOwnerToken(
  claims: TokenClaims
): claims is CompanyOwnerTokenClaims {
  return claims.tokenType === "company_owner";
}

export function isEmployeeToken(
  claims: TokenClaims
): claims is EmployeeTokenClaims {
  return claims.tokenType === "employee";
}

/** Either tenant-scoped persona — useful where logic only cares about
 *  "is this request scoped to a tenant" and not which specific persona */
export type TenantScopedTokenClaims =
  | CompanyOwnerTokenClaims
  | EmployeeTokenClaims;

export function isTenantScopedToken(
  claims: TokenClaims
): claims is TenantScopedTokenClaims {
  return claims.tokenType === "company_owner" || claims.tokenType === "employee";
}

// ─── Utility: Omit that distributes over a union ───────────────────────────
//
// TypeScript's built-in `Omit<T, K>` does NOT distribute over a union —
// `Omit<A | B, "x">` flattens to a single object type with the combined
// keys of A and B, losing the discriminant that lets each branch have its
// own extra fields. `DistributiveOmit` re-applies Omit to each union member
// individually via a conditional type, preserving the discriminated union
// shape. This is what allows `signToken()` to accept "TokenClaims minus the
// server-generated fields" while still requiring the CORRECT persona-
// specific fields (e.g. `tenantId` for company_owner/employee, `permissions`
// for super_admin) depending on which `tokenType` is passed in.
export type DistributiveOmit<T, K extends keyof never> = T extends unknown
  ? Omit<T, K>
  : never;
