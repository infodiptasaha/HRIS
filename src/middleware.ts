/**
 * Phase 2.1 — Gateway Edge Middleware
 * ======================================
 * Runs on Vercel's Edge runtime, in front of every request matched by
 * `config.matcher` below. Responsibilities, in order:
 *
 *   1. Parse the request host to determine which portal is being accessed
 *      (super-admin, a specific tenant's portal, or a public/marketing
 *      route that needs no auth at all).
 *   2. Read the HttpOnly JWT cookie — never accessible to client JS, which
 *      is what makes it resistant to XSS-based token theft (unlike a JWT
 *      stored in localStorage).
 *   3. Verify the JWT's signature, issuer, audience, and expiry using the
 *      PUBLIC key only — middleware never holds the private signing key.
 *   4. For tenant-scoped portals, cross-check the token's `tenantSlug`
 *      claim against the actual subdomain in the request. A valid,
 *      correctly-signed token for tenant A presented against tenant B's
 *      subdomain is REJECTED, even though signature verification alone
 *      would pass. This is the structural defense against a stolen or
 *      replayed cookie being used to cross tenant boundaries.
 *   5. On success, inject `x-tenant-id`, `x-user-id`, `x-user-role` into
 *      the request headers before forwarding downstream. API routes then
 *      trust these headers implicitly — middleware has already done the
 *      verification work, so there's exactly one place that decides
 *      "is this request authenticated for this tenant," not N copies of
 *      that logic scattered across route handlers.
 *
 * CRITICAL SECURITY INVARIANT — read before modifying this file:
 * `x-tenant-id` / `x-user-id` / `x-user-role` are ONLY trustworthy in
 * downstream route handlers because middleware UNCONDITIONALLY STRIPS any
 * client-supplied versions of these exact header names before setting its
 * own verified values. If this stripping is ever removed, a request could
 * simply set `x-user-role: super_admin` as a raw HTTP header and every
 * downstream route would trust it. The strip-then-set order in this file
 * is not incidental — it is the entire security model.
 */

import { NextResponse, type NextRequest } from "next/server";
import {
  verifyToken,
  TokenVerificationError,
} from "@/lib/auth/jwt";
import {
  isSuperAdminToken,
  isTenantScopedToken,
  type TokenClaims,
} from "@/types/jwt";
import { AUTH_COOKIE_NAME } from "@/lib/auth/cookies";

const PLATFORM_ROOT_DOMAIN = process.env.PLATFORM_ROOT_DOMAIN ?? "yourhris.com";
const SUPER_ADMIN_SUBDOMAIN = "admin";

// Trusted header names that middleware exclusively controls. Listed once
// here so the "strip" step and the "set" step can never drift apart.
const TRUSTED_HEADERS = ["x-tenant-id", "x-user-id", "x-user-role"] as const;

type PortalType = "super-admin" | "tenant" | "public";

interface HostResolution {
  portalType: PortalType;
  /** The tenant subdomain extracted from the host, if portalType === "tenant" */
  tenantSlug: string | null;
}

function resolveHost(host: string): HostResolution {
  // Strip port for local dev (e.g. "acme-corp.localhost:3000")
  const hostWithoutPort = host.split(":")[0];

  // Local development convenience: {slug}.localhost
  if (hostWithoutPort.endsWith(".localhost") || hostWithoutPort === "localhost") {
    const parts = hostWithoutPort.split(".");
    if (parts.length === 2 && parts[0] === SUPER_ADMIN_SUBDOMAIN) {
      return { portalType: "super-admin", tenantSlug: null };
    }
    if (parts.length === 2 && parts[1] === "localhost" && parts[0] !== "localhost") {
      return { portalType: "tenant", tenantSlug: parts[0] };
    }
    return { portalType: "public", tenantSlug: null };
  }

  if (!hostWithoutPort.endsWith(PLATFORM_ROOT_DOMAIN)) {
    // Unrecognized host entirely (e.g. a misconfigured custom domain
    // pointed here by mistake) — treat as public, deny anything sensitive
    // downstream by simply having no tenant/admin context to inject.
    return { portalType: "public", tenantSlug: null };
  }

  const subdomainPart = hostWithoutPort
    .slice(0, hostWithoutPort.length - PLATFORM_ROOT_DOMAIN.length)
    .replace(/\.$/, "");

  if (subdomainPart === "" || subdomainPart === "www") {
    return { portalType: "public", tenantSlug: null };
  }

  if (subdomainPart === SUPER_ADMIN_SUBDOMAIN) {
    return { portalType: "super-admin", tenantSlug: null };
  }

  return { portalType: "tenant", tenantSlug: subdomainPart };
}

function stripTrustedHeaders(requestHeaders: Headers): void {
  for (const header of TRUSTED_HEADERS) {
    requestHeaders.delete(header);
  }
}

function redirectToLogin(req: NextRequest, portalType: PortalType): NextResponse {
  const loginPath =
    portalType === "super-admin" ? "/super-admin/login" : "/login";
  const url = new URL(loginPath, req.url);
  return NextResponse.redirect(url);
}

export async function middleware(req: NextRequest) {
  const host = req.headers.get("host") ?? "";
  const { portalType, tenantSlug } = resolveHost(host);

  // Always start from a clean header set — strip any client-supplied
  // trusted headers before doing anything else, regardless of which
  // branch below executes. This protects public routes too, in case a
  // public route is later changed to read one of these headers.
  const requestHeaders = new Headers(req.headers);
  stripTrustedHeaders(requestHeaders);

  if (portalType === "public") {
    // No auth required, no context to inject. Marketing pages, health
    // checks, etc. Still forward with stripped headers as a defense-in-
    // depth measure.
    return NextResponse.next({ request: { headers: requestHeaders } });
  }

  const token = req.cookies.get(AUTH_COOKIE_NAME)?.value;

  if (!token) {
    return redirectToLogin(req, portalType);
  }

  const expectedAudience =
    portalType === "super-admin" ? "super-admin-portal" : "tenant-portal";

  let claims: TokenClaims;
  try {
    claims = await verifyToken(token, expectedAudience);
  } catch (err) {
    if (err instanceof TokenVerificationError) {
      // Any verification failure (expired, bad signature, wrong issuer,
      // wrong audience) results in the same outward behavior: redirect to
      // login. We deliberately do NOT leak which specific reason it was
      // to the client via a different response shape — that information
      // is logged server-side only, to avoid giving an attacker probing
      // signal about why their forged/stolen token failed.
      console.warn(`[middleware] Token verification failed: ${err.reason}`);
    } else {
      console.error("[middleware] Unexpected error during token verification:", err);
    }
    return redirectToLogin(req, portalType);
  }

  // ── Super admin portal ──
  if (portalType === "super-admin") {
    if (!isSuperAdminToken(claims)) {
      // Audience already filtered this in verifyToken, but tokenType is
      // checked explicitly too — defense in depth against any future
      // change that loosens the audience check.
      return redirectToLogin(req, portalType);
    }

    requestHeaders.set("x-user-id", claims.sub);
    requestHeaders.set("x-user-role", "super_admin");
    // Deliberately NO x-tenant-id — super admin operates platform-wide,
    // not scoped to any tenant database.

    return NextResponse.next({ request: { headers: requestHeaders } });
  }

  // ── Tenant portal (Company Owner or Employee) ──
  if (portalType === "tenant") {
    if (!isTenantScopedToken(claims)) {
      return redirectToLogin(req, portalType);
    }

    // THE critical cross-tenant defense: the token's tenantSlug claim
    // must match the subdomain actually being accessed. A signature-valid
    // token for "acme-corp" presented against "globex-inc.yourhris.com"
    // is rejected here, even though jwtVerify() already passed.
    if (claims.tenantSlug !== tenantSlug) {
      console.warn(
        `[middleware] Tenant mismatch: token for "${claims.tenantSlug}" ` +
          `presented against subdomain "${tenantSlug}". Possible token ` +
          "replay across tenants — rejecting."
      );
      return redirectToLogin(req, portalType);
    }

    requestHeaders.set("x-tenant-id", claims.tenantId);
    requestHeaders.set("x-user-id", claims.sub);
    requestHeaders.set(
      "x-user-role",
      claims.tokenType === "company_owner" ? "company_owner" : claims.role
    );

    return NextResponse.next({ request: { headers: requestHeaders } });
  }

  // Unreachable given the portalType union, but keeps TypeScript and
  // runtime behavior aligned if the union is ever extended.
  return redirectToLogin(req, portalType);
}

export const config = {
  // Run on every route except static assets and Next.js internals.
  // Health check and auth endpoints ARE matched (they're public-safe by
  // design — login routes have no token to check yet, and health check
  // resolves to portalType "public" given how PLATFORM_ROOT_DOMAIN
  // matching works for the bare apex/health-check host).
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico).*)",
  ],
};
