/**
 * Phase 2 — Logout
 * ===================
 * POST /api/auth/logout
 *
 * Shared across all three personas — clearing the HttpOnly cookie is
 * identical regardless of who was logged in. No DB call needed since
 * these are stateless JWTs with no server-side session record to revoke
 * (a deliberate scope cut for Phase 2 — see jwt.ts notes on short TTLs
 * being the chosen mitigation instead of a revocation list).
 */

import { NextResponse } from "next/server";
import { clearAuthCookie } from "@/lib/auth/cookies";

export async function POST() {
  clearAuthCookie();
  return NextResponse.json({ success: true });
}
