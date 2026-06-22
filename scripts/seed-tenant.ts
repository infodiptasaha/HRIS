/**
 * Phase 3 — Tenant Sample Data Seeder
 * ======================================
 * Populates a provisioned tenant with a company owner account and a small
 * org chart of sample employees, useful for manually testing login flows,
 * the org chart $graphLookup endpoint, and field-level RBAC behavior.
 *
 * USAGE:
 *   npm run db:seed-tenant -- --slug=acme-corp --password=SomeStrongPassword123
 *
 * Creates:
 *   - 1 company owner (owner@{slug}.example / the given password)
 *   - 1 hr_admin (hr@{slug}.example) scoped to "Engineering" department
 *   - 1 manager (manager@{slug}.example) in "Engineering"
 *   - 2 employees reporting to that manager, one in "Engineering" and one
 *     in "Sales" — useful for verifying the hr_admin's department
 *     scoping actually excludes the Sales employee's compensation.
 *
 * All accounts use the SAME password (the one you pass via --password) for
 * convenience in testing. Never use this script against a production
 * tenant with real data.
 */

import { MongoClient } from "mongodb";
import { hashPassword } from "../src/lib/auth/password";
import type { TenantDocument } from "../src/lib/db/platform-schema";
import type { CompanyOwnerDocument } from "../src/lib/db/tenant-auth-schema";
import type { EmployeeDocument } from "../src/lib/db/employee-schema";

function parseArgs(): Record<string, string> {
  const args: Record<string, string> = {};
  for (const arg of process.argv.slice(2)) {
    const match = arg.match(/^--([^=]+)=(.*)$/);
    if (match) args[match[1]] = match[2];
  }
  return args;
}

async function main() {
  const args = parseArgs();
  const slug = args.slug;
  const password = args.password;

  if (!slug || !password) {
    console.error(
      "Usage: npm run db:seed-tenant -- --slug=acme-corp --password=SomeStrongPassword123"
    );
    process.exit(1);
  }

  if (password.length < 12) {
    console.error("Password must be at least 12 characters for this seed script.");
    process.exit(1);
  }

  const MONGODB_URI = process.env.MONGODB_URI;
  if (!MONGODB_URI) {
    console.error("MONGODB_URI not set. Check your .env.local.");
    process.exit(1);
  }

  const platformDbName = process.env.PLATFORM_ADMIN_DB ?? "platform_admin";
  const client = new MongoClient(MONGODB_URI);

  try {
    await client.connect();

    const platformDb = client.db(platformDbName);
    const tenant = await platformDb
      .collection<TenantDocument>("tenants")
      .findOne({ slug });

    if (!tenant) {
      console.error(`✗ No tenant found with slug "${slug}". Run db:provision-tenant first.`);
      process.exit(1);
    }

    const tenantDb = client.db(tenant.databaseName);
    const passwordHash = await hashPassword(password);
    const now = new Date();

    console.log(`\n→ Seeding sample data into "${tenant.databaseName}"\n`);

    // ── Company owner ──
    const owner: CompanyOwnerDocument = {
      email: `owner@${slug}.example`,
      passwordHash,
      fullName: "Sam Owner",
      isActive: true,
      lastLoginAt: null,
      createdAt: now,
    };
    await tenantDb.collection<CompanyOwnerDocument>("company_owners").insertOne(owner);
    console.log(`  ✓ Company owner: ${owner.email}`);

    // ── Manager (created first so employees below can reference its employeeId) ──
    const managerEmployeeId = "EMP-00001";
    const manager: EmployeeDocument = {
      employeeId: managerEmployeeId,
      email: `manager@${slug}.example`,
      passwordHash,
      fullName: "Morgan Manager",
      role: "manager",
      pii: {
        dateOfBirth: null,
        governmentIdNumber: null,
        address: null,
        phoneNumber: null,
        emergencyContact: null,
      },
      department: "Engineering",
      jobTitle: "Engineering Manager",
      managerId: null,
      directReportIds: ["EMP-00002", "EMP-00003"],
      currentCompensation: {
        effectiveDate: now,
        baseSalaryAnnual: 145000,
        currency: "USD",
        bonusTargetPercent: 15,
        changeReason: "initial_hire",
        approvedBy: "owner@" + slug + ".example",
        notes: "Seed data",
      },
      compensationHistory: [],
      leaveAccrualHistory: [],
      sensitiveFieldsRestricted: false,
      employment: {
        status: "active",
        hireDate: now,
        terminationDate: null,
        employmentType: "full_time",
      },
      isActive: true,
      lastLoginAt: null,
      createdAt: now,
      updatedAt: now,
    };

    // ── HR admin, scoped to Engineering ──
    const hrAdmin: EmployeeDocument = {
      employeeId: "EMP-00004",
      email: `hr@${slug}.example`,
      passwordHash,
      fullName: "Hana Reyes",
      role: "hr_admin",
      pii: {
        dateOfBirth: null,
        governmentIdNumber: null,
        address: null,
        phoneNumber: null,
        emergencyContact: null,
      },
      department: "Engineering",
      jobTitle: "HR Business Partner",
      managerId: null,
      directReportIds: [],
      currentCompensation: {
        effectiveDate: now,
        baseSalaryAnnual: 95000,
        currency: "USD",
        bonusTargetPercent: 5,
        changeReason: "initial_hire",
        approvedBy: "owner@" + slug + ".example",
        notes: "Seed data",
      },
      compensationHistory: [],
      leaveAccrualHistory: [],
      sensitiveFieldsRestricted: false,
      employment: {
        status: "active",
        hireDate: now,
        terminationDate: null,
        employmentType: "full_time",
      },
      isActive: true,
      lastLoginAt: null,
      createdAt: now,
      updatedAt: now,
    };

    // ── Employee 1: Engineering, reports to manager ──
    const engineeringEmployee: EmployeeDocument = {
      employeeId: "EMP-00002",
      email: `engineer@${slug}.example`,
      passwordHash,
      fullName: "Erin Engineer",
      role: "employee",
      pii: {
        dateOfBirth: null,
        governmentIdNumber: null,
        address: null,
        phoneNumber: null,
        emergencyContact: null,
      },
      department: "Engineering",
      jobTitle: "Software Engineer",
      managerId: managerEmployeeId,
      directReportIds: [],
      currentCompensation: {
        effectiveDate: now,
        baseSalaryAnnual: 120000,
        currency: "USD",
        bonusTargetPercent: 10,
        changeReason: "initial_hire",
        approvedBy: "manager@" + slug + ".example",
        notes: "Seed data",
      },
      compensationHistory: [],
      leaveAccrualHistory: [],
      sensitiveFieldsRestricted: false,
      employment: {
        status: "active",
        hireDate: now,
        terminationDate: null,
        employmentType: "full_time",
      },
      isActive: true,
      lastLoginAt: null,
      createdAt: now,
      updatedAt: now,
    };

    // ── Employee 2: Sales, ALSO reports to the Engineering manager
    //    (cross-department reporting line — deliberately included to
    //    test that hr_admin's department scoping correctly EXCLUDES this
    //    employee's compensation, since hr_admin is scoped to
    //    "Engineering" but this employee's department is "Sales") ──
    const salesEmployee: EmployeeDocument = {
      employeeId: "EMP-00003",
      email: `sales@${slug}.example`,
      passwordHash,
      fullName: "Sal Esperson",
      role: "employee",
      pii: {
        dateOfBirth: null,
        governmentIdNumber: null,
        address: null,
        phoneNumber: null,
        emergencyContact: null,
      },
      department: "Sales",
      jobTitle: "Account Executive",
      managerId: managerEmployeeId,
      directReportIds: [],
      currentCompensation: {
        effectiveDate: now,
        baseSalaryAnnual: 90000,
        currency: "USD",
        bonusTargetPercent: 30,
        changeReason: "initial_hire",
        approvedBy: "manager@" + slug + ".example",
        notes: "Seed data — commission-heavy role",
      },
      compensationHistory: [],
      leaveAccrualHistory: [],
      sensitiveFieldsRestricted: false,
      employment: {
        status: "active",
        hireDate: now,
        terminationDate: null,
        employmentType: "full_time",
      },
      isActive: true,
      lastLoginAt: null,
      createdAt: now,
      updatedAt: now,
    };

    await tenantDb
      .collection<EmployeeDocument>("employees")
      .insertMany([manager, hrAdmin, engineeringEmployee, salesEmployee]);

    console.log(`  ✓ Manager: ${manager.email} (${manager.employeeId})`);
    console.log(`  ✓ HR Admin (Engineering-scoped): ${hrAdmin.email} (${hrAdmin.employeeId})`);
    console.log(`  ✓ Employee (Engineering): ${engineeringEmployee.email} (${engineeringEmployee.employeeId})`);
    console.log(`  ✓ Employee (Sales): ${salesEmployee.email} (${salesEmployee.employeeId})`);

    console.log(
      `\n✓ Done. All accounts use the password you provided.\n` +
        `  Test the org chart: GET /api/org-chart?rootEmployeeId=${managerEmployeeId}&direction=downward\n` +
        `  Test RBAC: log in as ${hrAdmin.email} and confirm ${salesEmployee.employeeId}'s ` +
        `compensation is hidden in /api/employees, while ${engineeringEmployee.employeeId}'s is visible.\n`
    );
  } catch (err) {
    console.error("✗ Seeding failed:", err);
    process.exit(1);
  } finally {
    await client.close();
  }
}

main();
