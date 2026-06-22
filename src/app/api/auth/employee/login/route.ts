/**
 * Phase 2 — Employee / Standard Admin Login
 * =============================================
 * POST /api/auth/employee/login
 *
 * Same tenant-resolution flow as company owner login, but queries the
 * `employees` collection and embeds ABAC attributes (department, direct
 * reports, sensitive-field restriction flag) into the token — see
 * src/types/jwt.ts EmployeeTokenClaims for why these travel with the
 * token rather than being re-fetched per request.
 */

import { NextResponse, type NextRequest } from "next/server";
import { getTenantDb } from "@/lib/db/connection";
import {
  resolveTenantBySlug,
  TenantNotFoundError,
  TenantInactiveError,
} from "@/lib/auth/tenant-resolution";
import { verifyPassword } from "@/lib/auth/password";
import { signToken } from "@/lib/auth/jwt";
import { setAuthCookie } from "@/lib/auth/cookies";
import type { EmployeeAuthDocument } from "@/lib/db/tenant-auth-schema";

const ACCESS_TOKEN_TTL_SECONDS = 60 * 60;
const GENERIC_AUTH_ERROR = "Invalid email or password.";
const DUMMY_HASH = "$2a$12$CwTycUXWue0Thq9StjUM0uJ8O8b8gFVz4F4VkHE6OTrJZWLLwMxxa";

function extractSlug(host: string): string {
  const platformRootDomain = process.env.PLATFORM_ROOT_DOMAIN ?? "yourhris.com";
  const hostWithoutPort = host.split(":")[0];

  if (hostWithoutPort.endsWith(".localhost")) {
    return hostWithoutPort.split(".")[0];
  }
  return hostWithoutPort.slice(0, hostWithoutPort.length - platformRootDomain.length - 1);
}

export async function POST(req: NextRequest) {
  const host = req.headers.get("host") ?? "";
  const slug = extractSlug(host);

  if (!slug) {
    return NextResponse.json({ error: "Tenant could not be determined from host" }, { status: 400 });
  }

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

  let tenant;
  try {
    tenant = await resolveTenantBySlug(slug);
  } catch (err) {
    if (err instanceof TenantNotFoundError || err instanceof TenantInactiveError) {
      return NextResponse.json({ error: GENERIC_AUTH_ERROR }, { status: 401 });
    }
    throw err;
  }

  const tenantDb = await getTenantDb(tenant.databaseName);
  const employee = await tenantDb
    .collection<EmployeeAuthDocument>("employees")
    .findOne({ email: email.toLowerCase().trim() });

  const isValid = await verifyPassword(password, employee?.passwordHash ?? DUMMY_HASH);

  if (
    !employee ||
    !isValid ||
    !employee.isActive ||
    employee.employment.status !== "active"
  ) {
    return NextResponse.json({ error: GENERIC_AUTH_ERROR }, { status: 401 });
  }

  const token = await signToken({
    sub: employee._id!.toString(),
    aud: "tenant-portal",
    tokenType: "employee",
    tenantId: tenant.databaseName,
    tenantSlug: tenant.slug,
    email: employee.email,
    fullName: employee.fullName,
    role: employee.role,
    abac: {
      employeeId: employee.employeeId,
      department: employee.department,
      directReportIds: employee.directReportIds,
      sensitiveFieldsRestricted: employee.sensitiveFieldsRestricted,
    },
  });

  setAuthCookie(token, ACCESS_TOKEN_TTL_SECONDS);

  await tenantDb
    .collection<EmployeeAuthDocument>("employees")
    .updateOne({ _id: employee._id }, { $set: { lastLoginAt: new Date() } });

  return NextResponse.json({
    success: true,
    user: {
      id: employee._id!.toString(),
      email: employee.email,
      fullName: employee.fullName,
      role: employee.role,
      tenantSlug: tenant.slug,
    },
  });
}
