/**
 * Phase 2 — Tenant User Schemas (Auth-relevant subset)
 * ========================================================
 * Defines the minimal auth-relevant shape of documents in a TENANT
 * database's `company_owners` and `employees` collections — just enough
 * for login routes to authenticate against. The full `employees` schema
 * (compensation history, leave accruals, org-chart fields) is defined in
 * Phase 3; this file only adds what Phase 2's login flow needs and is
 * extended, not duplicated, in Phase 3.
 */

import type { ObjectId } from "mongodb";
import type { EmployeeRole } from "@/types/jwt";

export interface CompanyOwnerDocument {
  _id?: ObjectId;
  email: string;
  passwordHash: string;
  fullName: string;
  isActive: boolean;
  lastLoginAt: Date | null;
  createdAt: Date;
}

/**
 * Auth-relevant subset of the employees collection. Phase 3 will extend
 * this same interface (not redefine it) with compensation, leave accrual,
 * and org-chart fields — declared here so Phase 2's login route has a
 * concrete, correct type to compile against without waiting for Phase 3.
 */
export interface EmployeeAuthDocument {
  _id?: ObjectId;
  employeeId: string;
  email: string;
  passwordHash: string;
  fullName: string;
  role: EmployeeRole;
  department: string | null;
  managerId: string | null;
  /** Populated lazily / denormalized on write when this employee becomes
   *  a manager — avoids a $graphLookup on every login. See Phase 3.2 for
   *  the org-chart traversal this denormalization is paired with. */
  directReportIds: string[];
  sensitiveFieldsRestricted: boolean;
  employment: {
    status: "active" | "on_leave" | "terminated";
  };
  isActive: boolean;
  lastLoginAt: Date | null;
}

export const companyOwnersValidator = {
  $jsonSchema: {
    bsonType: "object",
    required: ["email", "passwordHash", "fullName", "isActive", "createdAt"],
    properties: {
      email: { bsonType: "string", pattern: "^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$" },
      passwordHash: { bsonType: "string" },
      fullName: { bsonType: "string", minLength: 1 },
      isActive: { bsonType: "bool" },
      lastLoginAt: { bsonType: ["date", "null"] },
      createdAt: { bsonType: "date" },
    },
    additionalProperties: true,
  },
};

export const companyOwnersIndexes = [
  { key: { email: 1 }, name: "uniq_email", unique: true },
] as const;
