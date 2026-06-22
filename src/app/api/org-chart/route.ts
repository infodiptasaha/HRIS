/**
 * Phase 3.2 — Org Chart via $graphLookup
 * ==========================================
 * GET /api/org-chart?rootEmployeeId=EMP-00001
 *
 * Builds a live organizational chart by traversing managerId parent-child
 * links. $graphLookup does this in a SINGLE aggregation pipeline stage,
 * recursively walking the `managerId` reference within the same
 * collection, rather than requiring N application-layer round-trips (one
 * query per org-chart level, which is what you'd need without
 * $graphLookup — fine for a 2-level team, painful for a 5,000-person
 * company with deep reporting chains).
 *
 * DIRECTION OF TRAVERSAL:
 * This query walks UPWARD from a given employee to the CEO (or whatever
 * employee has managerId: null) by default, collecting the full management
 * chain. A separate query (see buildDownwardOrgChartPipeline below) walks
 * DOWNWARD from a manager to all their transitive reports — these are
 * different traversal directions and need different connectFromField/
 * connectToField configurations, explained inline.
 */

import { NextResponse, type NextRequest } from "next/server";
import type { Document } from "mongodb";
import { getTenantDb } from "@/lib/db/connection";
import { getTenantRequestContext, MissingRequestContextError } from "@/lib/auth/request-context";
import type { EmployeeDocument } from "@/lib/db/employee-schema";

export const dynamic = "force-dynamic";

/**
 * UPWARD traversal: given an employee, find their entire management
 * chain up to the top of the org. `startWith: "$managerId"` means "begin
 * by looking up the value of managerId on the starting document, then
 * keep following managerId -> employeeId links."
 */
function buildUpwardOrgChartPipeline(rootEmployeeId: string): Document[] {
  return [
    { $match: { employeeId: rootEmployeeId } },
    {
      $graphLookup: {
        from: "employees",
        startWith: "$managerId",
        connectFromField: "managerId",
        connectToField: "employeeId",
        as: "managementChain",
        maxDepth: 20, // safety bound — prevents runaway traversal on a
        // data integrity bug that accidentally creates a cycle (managerId
        // pointing back into the chain). 20 levels comfortably exceeds
        // any real enterprise org depth.
        depthField: "chainDepth",
      },
    },
    {
      $project: {
        _id: 0,
        employeeId: 1,
        fullName: 1,
        jobTitle: 1,
        managementChain: {
          $map: {
            input: {
              // Sort the chain by depth so the API response is ordered
              // from direct manager up to the CEO, not in arbitrary
              // traversal order (graphLookup does not guarantee order).
              $sortArray: { input: "$managementChain", sortBy: { chainDepth: 1 } },
            },
            as: "manager",
            in: {
              employeeId: "$$manager.employeeId",
              fullName: "$$manager.fullName",
              jobTitle: "$$manager.jobTitle",
              depth: "$$manager.chainDepth",
            },
          },
        },
      },
    },
  ];
}

/**
 * DOWNWARD traversal: given a manager, find every employee who reports to
 * them, directly or transitively (their reports' reports, etc).
 * `startWith: "$employeeId"` + `connectFromField: "employeeId"` +
 * `connectToField: "managerId"` reverses the direction compared to the
 * upward query — we're now asking "find documents whose managerId equals
 * THIS document's employeeId, then repeat."
 */
function buildDownwardOrgChartPipeline(rootEmployeeId: string): Document[] {
  return [
    { $match: { employeeId: rootEmployeeId } },
    {
      $graphLookup: {
        from: "employees",
        startWith: "$employeeId",
        connectFromField: "employeeId",
        connectToField: "managerId",
        as: "allReports",
        maxDepth: 20,
        depthField: "reportingDepth",
      },
    },
    {
      $project: {
        _id: 0,
        employeeId: 1,
        fullName: 1,
        jobTitle: 1,
        directReportCount: {
          $size: {
            $filter: {
              input: "$allReports",
              cond: { $eq: ["$$this.reportingDepth", 0] },
            },
          },
        },
        totalReportCount: { $size: "$allReports" },
        allReports: {
          $map: {
            input: { $sortArray: { input: "$allReports", sortBy: { reportingDepth: 1 } } },
            as: "report",
            in: {
              employeeId: "$$report.employeeId",
              fullName: "$$report.fullName",
              jobTitle: "$$report.jobTitle",
              managerId: "$$report.managerId",
              depth: "$$report.reportingDepth",
            },
          },
        },
      },
    },
  ];
}

export async function GET(req: NextRequest) {
  let context;
  try {
    context = getTenantRequestContext();
  } catch (err) {
    if (err instanceof MissingRequestContextError) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    throw err;
  }

  const rootEmployeeId = req.nextUrl.searchParams.get("rootEmployeeId");
  const direction = req.nextUrl.searchParams.get("direction") ?? "downward";

  if (!rootEmployeeId) {
    return NextResponse.json(
      { error: "rootEmployeeId query parameter is required" },
      { status: 400 }
    );
  }

  if (direction !== "upward" && direction !== "downward") {
    return NextResponse.json(
      { error: 'direction must be "upward" or "downward"' },
      { status: 400 }
    );
  }

  const tenantDb = await getTenantDb(context.tenantId);

  const pipeline =
    direction === "upward"
      ? buildUpwardOrgChartPipeline(rootEmployeeId)
      : buildDownwardOrgChartPipeline(rootEmployeeId);

  const result = await tenantDb
    .collection<EmployeeDocument>("employees")
    .aggregate(pipeline)
    .toArray();

  if (result.length === 0) {
    return NextResponse.json(
      { error: `No employee found with employeeId "${rootEmployeeId}"` },
      { status: 404 }
    );
  }

  return NextResponse.json({ direction, ...result[0] });
}
