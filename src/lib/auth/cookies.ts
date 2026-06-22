/**
 * Phase 2 — Auth Cookie Helper
 * ===============================
 * Centralizes cookie attributes so login/logout routes can't drift out of
 * sync (e.g. one route forgetting `httpOnly`, defeating the entire XSS
 * protection this design relies on).
 *
 * Cookie attribute choices, explained:
 *   - httpOnly: true     → inaccessible to client-side JS, the core defense
 *                          against XSS-based token theft (vs. localStorage)
 *   - secure: true        → never sent over plain HTTP (prod only; dev
 *                          allows non-secure for localhost convenience)
 *   - sameSite: "lax"     → sent on top-level navigation (so a login
 *                          redirect works) but NOT on cross-site requests
 *                          initiated by third-party sites, mitigating CSRF
 *   - path: "/"            → sent on all routes; tenant scoping is enforced
 *                          by JWT claims + middleware, not by cookie path
 */

import { cookies } from "next/headers";

export const AUTH_COOKIE_NAME = "hris_session";

const isProduction = process.env.NODE_ENV === "production";

export function setAuthCookie(token: string, maxAgeSeconds: number): void {
  cookies().set(AUTH_COOKIE_NAME, token, {
    httpOnly: true,
    secure: isProduction,
    sameSite: "lax",
    path: "/",
    maxAge: maxAgeSeconds,
  });
}

export function clearAuthCookie(): void {
  cookies().set(AUTH_COOKIE_NAME, "", {
    httpOnly: true,
    secure: isProduction,
    sameSite: "lax",
    path: "/",
    maxAge: 0,
  });
}
