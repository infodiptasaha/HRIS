/**
 * Phase 2 — Super Admin Login
 * ==============================
 * POST /api/auth/super-admin/login
 *
 * Authenticates against platform_admin.super_admins. On success, issues a
 * SuperAdminTokenClaims JWT with NO tenantId — super admins operate
 * platform-wide, not scoped to any single tenant database.
 */

import { NextResponse, type NextRequest } from "next/server";
import { getPlatformDb } from "@/lib/db/connection";
import { verifyPassword } from "@/lib/auth/password";
import { signToken } from "@/lib/auth/jwt";
import { setAuthCookie } from "@/lib/auth/cookies";
import type { SuperAdminTokenClaims } from "@/types/jwt";

interface SuperAdminDocument {
  _id: import("mongodb").ObjectId;
  email: string;
  passwordHash: string;
  fullName: string;
  isActive: boolean;
  permissions?: SuperAdminTokenClaims["permissions"];
}

const ACCESS_TOKEN_TTL_SECONDS = 15 * 60;

// Generic message for ALL auth failures — never reveal whether it was the
// email or the password that was wrong, and never reveal whether the
// account exists at all. This is the standard mitigation against account
// enumeration via login error messages.
const GENERIC_AUTH_ERROR = "Invalid email or password.";

export async function POST(req: NextRequest) {
  let body: { email?: string; password?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }

  const { email, password } = body;

  if (!email || !password || typeof email !== "string" || typeof password !== "string") {
    return NextResponse.json({ error: GENERIC_AUTH_ERROR }, { status: 401 });
  }

  const platformDb = await getPlatformDb();
  const superAdmin = await platformDb
    .collection<SuperAdminDocument>("super_admins")
    .findOne({ email: email.toLowerCase().trim() });

  // Deliberately perform the bcrypt comparison even on a "user not found"
  // result, against a dummy hash, to keep response timing consistent and
  // avoid a timing side-channel that reveals account existence.
  const DUMMY_HASH = "$2a$12$CwTycUXWue0Thq9StjUM0uJ8O8b8gFVz4F4VkHE6OTrJZWLLwMxxa";
  const isValid = await verifyPassword(password, superAdmin?.passwordHash ?? DUMMY_HASH);

  if (!superAdmin || !isValid || !superAdmin.isActive) {
    return NextResponse.json({ error: GENERIC_AUTH_ERROR }, { status: 401 });
  }

  const now = Math.floor(Date.now() / 1000);

  const token = await signToken({
    sub: superAdmin._id.toString(),
    aud: "super-admin-portal",
    tokenType: "super_admin",
    email: superAdmin.email,
    fullName: superAdmin.fullName,
    permissions: superAdmin.permissions ?? [],
  });

  setAuthCookie(token, ACCESS_TOKEN_TTL_SECONDS);

  await platformDb
    .collection<SuperAdminDocument>("super_admins")
    .updateOne({ _id: superAdmin._id }, { $set: { lastLoginAt: new Date(now * 1000) } });

  return NextResponse.json({
    success: true,
    user: {
      id: superAdmin._id.toString(),
      email: superAdmin.email,
      fullName: superAdmin.fullName,
    },
  });
}
