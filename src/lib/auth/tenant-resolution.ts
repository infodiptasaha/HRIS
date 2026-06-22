/**
 * Phase 2 — Tenant Resolution Helper
 * =====================================
 * Login routes on a tenant subdomain know the SLUG (from the host) but
 * need the actual physical DATABASE NAME to query against. This is the
 * one and only place that translation happens, backed by the
 * `platform_admin.tenants` registry — never derived by string convention
 * in route handlers (e.g. assuming `tenant_${slug}`), because the registry
 * is the documented source of truth (see docs/ARCHITECTURE_ISOLATION.md §6
 * on multi-cluster scaling, which depends on this indirection existing).
 */

import { getPlatformDb } from "@/lib/db/connection";
import type { TenantDocument } from "@/lib/db/platform-schema";

export class TenantNotFoundError extends Error {
  constructor(slug: string) {
    super(`No tenant found for slug "${slug}"`);
    this.name = "TenantNotFoundError";
  }
}

export class TenantInactiveError extends Error {
  constructor(slug: string) {
    super(`Tenant "${slug}" is not active`);
    this.name = "TenantInactiveError";
  }
}

/**
 * Resolves a tenant slug to its registry document. Throws if the tenant
 * doesn't exist OR is inactive/suspended/cancelled — callers should treat
 * both as "deny login" without distinguishing further to the end user
 * (avoid leaking tenant existence/billing state to an unauthenticated
 * caller probing subdomains).
 */
export async function resolveTenantBySlug(
  slug: string
): Promise<TenantDocument> {
  const platformDb = await getPlatformDb();
  const tenant = await platformDb
    .collection<TenantDocument>("tenants")
    .findOne({ slug });

  if (!tenant) {
    throw new TenantNotFoundError(slug);
  }

  if (!tenant.isActive || tenant.subscription.status === "cancelled" || tenant.subscription.status === "suspended") {
    throw new TenantInactiveError(slug);
  }

  return tenant;
}
