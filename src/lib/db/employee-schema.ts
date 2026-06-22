/**
 * Phase 3.1 — Employees Collection Schema (Full)
 * ==================================================
 * Extends the auth-relevant subset defined in Phase 2
 * (src/lib/db/tenant-auth-schema.ts) with the full HR data model:
 * compensation history, leave accrual timelines, and org-chart fields.
 *
 * DESIGN: EMBEDDING OVER REFERENCING
 * -------------------------------------
 * Compensation history and leave accrual history are embedded ARRAYS
 * within the employee document, not separate collections joined via
 * `$lookup`. This is a deliberate MongoDB document-modeling choice:
 *
 *   - Both are bounded, append-mostly, and always read together with the
 *     employee record (you essentially never query "all compensation
 *     changes across all employees" without also needing employee
 *     context) — the classic "data that is accessed together should be
 *     stored together" embedding heuristic.
 *   - It avoids N+1 query patterns: fetching an employee's current pay
 *     AND their raise history is one document read, not a join.
 *   - Atomic updates: giving a raise can be a single `$push` to
 *     `compensationHistory` in the SAME update operation that changes
 *     `currentCompensation`, guaranteeing they never go out of sync
 *     (no possibility of a partial write leaving one updated, the other not).
 *
 * The arrays are bounded in practice (a multi-year tenure might accrue
 * dozens of comp changes, not thousands), so this does NOT hit MongoDB's
 * 16MB document size ceiling or the "unbounded array anti-pattern" — if a
 * future requirement needed per-paycheck-level granularity (hundreds of
 * entries/year), THAT would warrant splitting into its own collection.
 * Compensation *changes* (raises, promotions, adjustments) at the rate
 * they actually occur for a single employee do not.
 */

import type { ObjectId } from "mongodb";
import type { EmployeeRole } from "@/types/jwt";

// ─── Embedded sub-documents ─────────────────────────────────────────────────

export interface CompensationRecord {
  effectiveDate: Date;
  baseSalaryAnnual: number;
  currency: string; // ISO 4217, e.g. "USD"
  bonusTargetPercent: number | null;
  changeReason:
    | "initial_hire"
    | "annual_review"
    | "promotion"
    | "market_adjustment"
    | "demotion"
    | "correction";
  /** Who approved this change — employeeId of the approver, for audit trail */
  approvedBy: string;
  notes: string | null;
}

export interface LeaveAccrualEntry {
  /** The accrual period this entry represents, e.g. a monthly accrual run */
  periodStart: Date;
  periodEnd: Date;
  leaveType: "pto" | "sick" | "parental" | "unpaid";
  /** Positive = accrued, negative = used. Running balance is computed by
   *  summing this array, NOT stored as a separate denormalized field —
   *  avoids the two ever disagreeing. For high-frequency reads of "current
   *  balance," compute via aggregation ($group + $sum) rather than
   *  recalculating in application code on every page load. */
  hoursDelta: number;
  /** For "used" entries, links to the leave request that consumed this
   *  time — null for accrual entries */
  relatedRequestId: string | null;
}

// ─── Main employee document ─────────────────────────────────────────────────

export interface EmployeeDocument {
  _id?: ObjectId;
  employeeId: string; // human-readable, e.g. "EMP-00231" — distinct from _id
  email: string;
  passwordHash: string;
  fullName: string;
  role: EmployeeRole;

  // ── Core PII ──
  // Deliberately a flat sub-object, not flattened into the root document,
  // so field-level RBAC projections (Phase 3.3) can hide/show this whole
  // block with a single projection key rather than enumerating every
  // individual PII field.
  pii: {
    dateOfBirth: Date | null;
    /** Government ID (SSN/national insurance number/etc) — STORED
     *  ENCRYPTED via CSFLE in Phase 5, never in plaintext in production.
     *  Typed as string here at the document-shape level; the encryption
     *  happens transparently at the driver layer per Phase 5's CSFLE
     *  configuration, so application code reads/writes a plaintext-looking
     *  string and the driver handles ciphertext on the wire and at rest. */
    governmentIdNumber: string | null;
    address: {
      line1: string;
      line2: string | null;
      city: string;
      stateOrProvince: string;
      postalCode: string;
      countryCode: string; // ISO 3166-1 alpha-2
    } | null;
    phoneNumber: string | null;
    emergencyContact: {
      name: string;
      relationship: string;
      phoneNumber: string;
    } | null;
  };

  // ── Org structure ──
  department: string | null;
  jobTitle: string;
  /** employeeId (NOT _id) of this employee's manager. Using the
   *  human-readable employeeId rather than ObjectId keeps $graphLookup
   *  queries (Phase 3.2) readable in aggregation output and avoids ObjectId
   *  round-tripping in API responses that display org charts. */
  managerId: string | null;
  /** Denormalized for fast "who reports to me" queries without a
   *  $graphLookup on every request. Kept in sync via application-layer
   *  writes whenever managerId changes on any employee (see Phase 3.2 for
   *  the write-side maintenance of this field). */
  directReportIds: string[];

  // ── Compensation (embedded history) ──
  currentCompensation: CompensationRecord;
  compensationHistory: CompensationRecord[];

  // ── Leave (embedded accrual timeline) ──
  leaveAccrualHistory: LeaveAccrualEntry[];

  // ── ABAC / sensitive-data flags ──
  sensitiveFieldsRestricted: boolean;

  // ── Employment status ──
  employment: {
    status: "active" | "on_leave" | "terminated";
    hireDate: Date;
    terminationDate: Date | null;
    employmentType: "full_time" | "part_time" | "contractor";
  };

  isActive: boolean;
  lastLoginAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

// ─── JSON Schema validator ──────────────────────────────────────────────────

export const employeesCollectionValidator = {
  $jsonSchema: {
    bsonType: "object",
    title: "Employee Document",
    required: [
      "employeeId",
      "email",
      "passwordHash",
      "fullName",
      "role",
      "pii",
      "jobTitle",
      "directReportIds",
      "currentCompensation",
      "compensationHistory",
      "leaveAccrualHistory",
      "sensitiveFieldsRestricted",
      "employment",
      "isActive",
      "createdAt",
      "updatedAt",
    ],
    properties: {
      employeeId: { bsonType: "string", pattern: "^EMP-[0-9]{5,}$" },
      email: { bsonType: "string", pattern: "^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$" },
      passwordHash: { bsonType: "string" },
      fullName: { bsonType: "string", minLength: 1 },
      role: { enum: ["hr_admin", "manager", "employee"] },
      department: { bsonType: ["string", "null"] },
      jobTitle: { bsonType: "string" },
      managerId: { bsonType: ["string", "null"] },
      directReportIds: { bsonType: "array", items: { bsonType: "string" } },
      pii: {
        bsonType: "object",
        properties: {
          dateOfBirth: { bsonType: ["date", "null"] },
          governmentIdNumber: { bsonType: ["string", "null", "binData"] },
          phoneNumber: { bsonType: ["string", "null"] },
        },
      },
      currentCompensation: {
        bsonType: "object",
        required: ["effectiveDate", "baseSalaryAnnual", "currency", "changeReason", "approvedBy"],
        properties: {
          effectiveDate: { bsonType: "date" },
          baseSalaryAnnual: { bsonType: ["double", "int"], minimum: 0 },
          currency: { bsonType: "string", pattern: "^[A-Z]{3}$" },
          changeReason: {
            enum: ["initial_hire", "annual_review", "promotion", "market_adjustment", "demotion", "correction"],
          },
          approvedBy: { bsonType: "string" },
        },
      },
      compensationHistory: {
        bsonType: "array",
        items: { bsonType: "object" },
      },
      leaveAccrualHistory: {
        bsonType: "array",
        items: { bsonType: "object" },
      },
      sensitiveFieldsRestricted: { bsonType: "bool" },
      employment: {
        bsonType: "object",
        required: ["status", "hireDate", "employmentType"],
        properties: {
          status: { enum: ["active", "on_leave", "terminated"] },
          hireDate: { bsonType: "date" },
          terminationDate: { bsonType: ["date", "null"] },
          employmentType: { enum: ["full_time", "part_time", "contractor"] },
        },
      },
      isActive: { bsonType: "bool" },
      createdAt: { bsonType: "date" },
      updatedAt: { bsonType: "date" },
    },
    additionalProperties: true,
  },
};

// ─── Index definitions ──────────────────────────────────────────────────────
//
// Beyond the basics already created in Phase 1's provision-tenant.ts
// (uniq_employeeId, idx_managerId, idx_employment_status), Phase 3 adds:

export const employeesPhase3Indexes = [
  {
    // Partial index: only active employees, since the overwhelming
    // majority of queries (directory lookups, org chart, payroll) filter
    // out terminated employees. A partial index is smaller and faster
    // than a full index that includes documents most queries exclude.
    key: { department: 1, "employment.status": 1 },
    name: "idx_department_active",
    partialFilterExpression: { "employment.status": "active" },
  },
  {
    // Text index with field weights for the employee directory search.
    // fullName weighted higher than jobTitle/department — a search for
    // "Garcia" should rank a name match above a department/title
    // coincidental substring match.
    key: { fullName: "text", jobTitle: "text", department: "text" },
    name: "idx_employee_search",
    weights: { fullName: 10, jobTitle: 3, department: 1 },
  },
  {
    // Supports the $graphLookup traversal in Phase 3.2 — $graphLookup
    // benefits from an index on the connectFromField/connectToField
    // equivalent, which here is managerId (already created in Phase 1,
    // listed here for documentation completeness/co-location with the
    // query that depends on it).
    key: { managerId: 1 },
    name: "idx_managerId_graphlookup",
  },
] as const;
