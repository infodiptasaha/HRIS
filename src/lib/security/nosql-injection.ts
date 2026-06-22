/**
 * Phase 5.4 — NoSQL Injection Prevention
 * ========================================
 * MongoDB/NoSQL injection is when an attacker passes a malicious object
 * as a query parameter, and the application naively uses it in a
 * MongoDB query.
 *
 * Example:
 *   GET /api/employees?filter={$ne: null}
 *   Backend: db.collection("employees").find(JSON.parse(req.query.filter))
 *   → Attacker just read ALL employees, bypassing RBAC
 *
 * Or via JSON body injection:
 *   POST /api/auth/login
 *   Body: { email: {$gt: ""}, password: {$gt: ""} }
 *   → Matches ANY email/password combo, bypassing auth
 *
 * DEFENSES:
 * 1. NEVER parse user-supplied query strings as objects directly
 * 2. Use only primitive types (string, number, boolean)
 * 3. For complex filters, build them explicitly in code
 * 4. Validate/whitelist field names before using them in queries
 * 5. Avoid eval() or vm.runInThisContext() on user input
 * 6. Use MongoDB's schema validation (which we already do)
 *
 * This module provides helpers to enforce these practices.
 */

/**
 * List of field names that are safe to use in user-supplied filter queries.
 * Routes must explicitly allow a field before using it.
 *
 * Start conservative: empty list. Each route adds the fields it needs.
 * This whitelist prevents "$ne", "$gt", "$regex", etc. from ever being
 * interpreted as MongoDB operators.
 */
export const WHITELISTED_FILTER_FIELDS = {
  employees: ["department", "employment.status", "isActive", "role", "jobTitle"],
  payroll_records: ["periodKey", "employeeId"],
  audit_logs: ["action", "periodKey"],
} as const;

/**
 * Validates that a string is a valid MongoDB collection name.
 * Prevents injection via collection name (e.g. "employees; DROP TABLE...")
 */
export function isValidCollectionName(name: string): boolean {
  // Alphanumeric, underscore, hyphen only
  return /^[a-zA-Z0-9_-]+$/.test(name);
}

/**
 * Validates that a string is a valid field name (includes dot notation for nested).
 * Prevents injection via field names (e.g. "$where" in aggregation).
 */
export function isValidFieldName(name: string): boolean {
  // Alphanumeric, underscore, dot, hyphen only
  // No spaces, no quotes, no $ operators
  return /^[a-zA-Z0-9_.:-]+$/.test(name) && !name.startsWith("$");
}

/**
 * Safely extracts a string filter value, rejecting objects/arrays/etc.
 *
 * Usage:
 *   const department = extractFilterString(req.query.department);
 *   const employees = await db.collection("employees")
 *     .find({ department }).toArray();
 */
export function extractFilterString(
  value: unknown
): string {
  if (typeof value !== "string") {
    throw new Error(
      `Filter value must be a string, got ${typeof value}. ` +
        `NoSQL injection attempt detected.`
    );
  }
  return value;
}

/**
 * Safely extracts a numeric filter value.
 */
export function extractFilterNumber(
  value: unknown
): number {
  if (typeof value === "number") return value;
  if (typeof value === "string") {
    const num = parseFloat(value);
    if (isNaN(num)) {
      throw new Error(
        `Filter value must be a valid number, got "${value}". ` +
          `NoSQL injection attempt detected.`
      );
    }
    return num;
  }
  throw new Error(
    `Filter value must be a number or numeric string, got ${typeof value}. ` +
      `NoSQL injection attempt detected.`
  );
}

/**
 * Safely extracts a boolean filter value.
 */
export function extractFilterBoolean(
  value: unknown
): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    if (value.toLowerCase() === "true") return true;
    if (value.toLowerCase() === "false") return false;
    throw new Error(
      `Filter value must be a boolean or "true"/"false", got "${value}". ` +
        `NoSQL injection attempt detected.`
    );
  }
  throw new Error(
    `Filter value must be a boolean, got ${typeof value}. ` +
      `NoSQL injection attempt detected.`
  );
}

/**
 * Builds a safe query filter from user-supplied parameters.
 *
 * Usage:
 *   const filter = buildSafeFilter(req.query, {
 *     allowedFields: ["department", "isActive"],
 *     numberFields: ["age"],
 *     booleanFields: ["isActive"],
 *   });
 *   const docs = await db.collection("employees").find(filter).toArray();
 */
export function buildSafeFilter(
  queryParams: Record<string, unknown>,
  config: {
    allowedFields: string[];
    numberFields?: string[];
    booleanFields?: string[];
  }
): Record<string, unknown> {
  const filter: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(queryParams)) {
    if (!config.allowedFields.includes(key)) {
      throw new Error(
        `Filter field "${key}" is not allowed. ` +
          `Allowed fields: ${config.allowedFields.join(", ")}`
      );
    }

    if (!isValidFieldName(key)) {
      throw new Error(
        `Filter field name "${key}" contains invalid characters. ` +
          `NoSQL injection attempt detected.`
      );
    }

    if (config.numberFields?.includes(key)) {
      filter[key] = extractFilterNumber(value);
    } else if (config.booleanFields?.includes(key)) {
      filter[key] = extractFilterBoolean(value);
    } else {
      filter[key] = extractFilterString(value);
    }
  }

  return filter;
}

/**
 * Example endpoint using safe filtering:
 *
 * ```
 * export async function GET(req: NextRequest) {
 *   const context = getTenantRequestContext();
 *   const tenantDb = await getTenantDb(context.tenantId);
 *
 *   try {
 *     const filter = buildSafeFilter(
 *       Object.fromEntries(req.nextUrl.searchParams),
 *       {
 *         allowedFields: ["department", "isActive"],
 *         booleanFields: ["isActive"],
 *       }
 *     );
 *     const employees = await tenantDb
 *       .collection("employees")
 *       .find(filter)
 *       .toArray();
 *     return NextResponse.json({ employees });
 *   } catch (err) {
 *     if (err instanceof Error) {
 *       return NextResponse.json(
 *         { error: err.message },
 *         { status: 400 }
 *       );
 *     }
 *     throw err;
 *   }
 * }
 * ```
 */
