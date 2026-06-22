/**
 * Phase 1 — Database Health Check Endpoint
 * ===========================================
 * GET /api/health/db
 *
 * Verifies the singleton connection pool is live and the platform_admin
 * database is reachable. Useful for Vercel deployment smoke tests and
 * uptime monitoring (e.g. wire this into a status-page ping).
 *
 * Does NOT expose tenant data or accept any tenant-scoped input — this
 * route is intentionally pre-auth/pre-middleware-context, since its only
 * job is "is the database reachable at all."
 */

import { NextResponse } from "next/server";
import { getPlatformDb } from "@/lib/db/connection";

export const dynamic = "force-dynamic"; // never statically cache a health check

export async function GET() {
  const startedAt = Date.now();

  try {
    const db = await getPlatformDb();
    // `ping` is the cheapest possible round-trip — confirms auth + network
    // path without touching any collection.
    await db.command({ ping: 1 });

    const latencyMs = Date.now() - startedAt;

    return NextResponse.json(
      {
        status: "ok",
        database: db.databaseName,
        latencyMs,
        timestamp: new Date().toISOString(),
      },
      { status: 200 }
    );
  } catch (err) {
    const latencyMs = Date.now() - startedAt;
    console.error("[health/db] MongoDB ping failed:", err);

    return NextResponse.json(
      {
        status: "error",
        message: "Database unreachable",
        latencyMs,
        timestamp: new Date().toISOString(),
      },
      { status: 503 }
    );
  }
}
