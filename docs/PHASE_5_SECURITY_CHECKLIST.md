/**
 * Phase 5.6 — Production Security Checklist & Deployment Guide
 * ================================================================
 * Use this checklist before deploying to production.
 * A single unchecked item can result in data breaches, compliance violations,
 * or service outages.
 */

export const SECURITY_CHECKLIST = {
  "Database & Encryption": {
    "CSFLE configured": {
      description: "Encrypt sensitive PII fields (SSN, gov ID, address, DOB) at the driver level",
      steps: [
        "1. Generate a master key: openssl rand -base64 96 > master-key.txt",
        "2. Store CSFLE_MASTER_KEY in Vercel encrypted env vars (never in git)",
        "3. Create a data key in MongoDB's __keyVault collection",
        "4. Configure MongoClient with AutoEncryption schema (src/lib/security/csfle.ts)",
        "5. Run a one-time migration to encrypt existing plaintext data",
        "6. Verify encrypted fields cannot be queried as plaintext",
      ],
      critical: true,
    },
    "MongoDB Atlas access controls": {
      description: "Restrict who can access MongoDB admin functions",
      steps: [
        "1. Remove the default 'admin' user from MongoDB Atlas",
        "2. Create separate users for: production app, CI/CD, backups",
        "3. Each user has minimal required roles (no superuser roles for app)",
        "4. Enable IP address whitelisting: only Vercel's IP ranges allowed",
        "5. Use VPC for production (private network, no internet exposure)",
        "6. Rotate passwords quarterly",
      ],
      critical: true,
    },
    "Backups configured": {
      description: "Automated backup and recovery strategy",
      steps: [
        "1. Enable MongoDB Atlas automated backups (daily snapshots)",
        "2. Test restore from backup at least monthly",
        "3. Backups are encrypted at rest (default in Atlas)",
        "4. Backup retention: 30 days minimum",
        "5. Document RTO (Recovery Time Objective) and RPO (Recovery Point Objective)",
      ],
      critical: true,
    },
  },

  "Authentication & Authorization": {
    "JWT keys are truly secret": {
      description: "Private key never exposed, rotated regularly",
      steps: [
        "1. Private key is 4096-bit RSA minimum",
        "2. Private key lives ONLY in .env.local (dev) and Vercel env vars (prod)",
        "3. Never paste private key into chat, logs, error messages, or documentation",
        "4. Rotate keys every 90 days",
        "5. If private key is ever exposed, rotate immediately and invalidate all issued tokens",
      ],
      critical: true,
    },
    "Session timeout enforced": {
      description: "Tokens expire and cannot be reused indefinitely",
      steps: [
        "1. Super admin tokens: 15 minute expiry",
        "2. Company owner tokens: 30 minute expiry",
        "3. Employee tokens: 60 minute expiry",
        "4. Token cannot be extended without re-login",
        "5. Logout clears the session cookie (httpOnly, secure, sameSite=Lax)",
      ],
      critical: true,
    },
    "IDOR hardening in place": {
      description: "Every endpoint checks authorization per-resource",
      steps: [
        "1. Audit all GET /api/[id] routes for IDOR",
        "2. Every route calls authorizeEmployeeRead() or equivalent",
        "3. Use 403 (not 404) for 'resource not found or not authorized'",
        "4. Create a test suite: verify hr_admin from Dept A cannot read Dept B salary",
        "5. Do not leak information via response times or response sizes",
      ],
      critical: true,
    },
  },

  "Input Validation & Injection Prevention": {
    "NoSQL injection defenses": {
      description: "User input cannot become MongoDB operators",
      steps: [
        "1. Never parse query strings as JSON objects directly",
        "2. Use buildSafeFilter() for all user-supplied filters",
        "3. Whitelist allowed field names explicitly",
        "4. Validate field names with isValidFieldName()",
        "5. Test with payloads like {$ne: null}, {$gt: ''}, {$where: '...'} — all rejected",
      ],
      critical: true,
    },
    "XSS prevention": {
      description: "User input cannot break out of JSON responses",
      steps: [
        "1. All API responses are JSON (Content-Type: application/json)",
        "2. No HTML templates server-rendered with user input (Phase 4+ only has APIs)",
        "3. If a frontend is added later, use template frameworks that escape by default",
      ],
      critical: false,
    },
  },

  "Cross-Tenant & Data Isolation": {
    "Tenant isolation verified": {
      description: "Physical database isolation prevents cross-tenant leaks",
      steps: [
        "1. Each tenant gets its own MongoDB database (not just a collection)",
        "2. Middleware correctly extracts tenantId from JWT claims, not URL",
        "3. All getTenantDb() calls validate the tenantId matches the JWT claim",
        "4. Run a test: log in as tenant A, call /api/employees, verify no tenant B data",
        "5. Document the physical isolation architecture (already in README)",
      ],
      critical: true,
    },
    "x-tenant-id header is immutable": {
      description: "Middleware strips client-supplied x-tenant-id before setting verified value",
      steps: [
        "1. Middleware reads req.headers.get('x-tenant-id')",
        "2. Immediately deletes this header (cannot be trusted)",
        "3. Computes the actual tenantId from JWT claim",
        "4. Sets req.headers.set('x-tenant-id', verifiedTenantId)",
        "5. Downstream routes ONLY trust the re-set header, never client input",
      ],
      critical: true,
    },
  },

  "API Security": {
    "Rate limiting": {
      description: "Prevent brute-force attacks and DDoS",
      steps: [
        "1. Implement rate limiting on login endpoints (10 requests/minute per IP)",
        "2. Implement rate limiting on payroll endpoints (1 request/minute per tenant)",
        "3. Use a rate limiter library (e.g., redis-based) or Vercel's built-in",
        "4. Return 429 (Too Many Requests) when limit exceeded",
      ],
      critical: true,
    },
    "HTTPS enforced": {
      description: "All traffic is encrypted in transit",
      steps: [
        "1. Vercel auto-enforces HTTPS (non-negotiable)",
        "2. Set HSTS header: Strict-Transport-Security: max-age=31536000",
        "3. Redirect HTTP → HTTPS",
        "4. Cookie: Secure flag is set (only sent over HTTPS)",
      ],
      critical: true,
    },
  },

  "Compliance & Auditing": {
    "GDPR Right to be Forgotten": {
      description: "Tenants can request complete data deletion",
      steps: [
        "1. POST /api/admin/tenant/request-deletion implemented (two-step confirmation)",
        "2. Deletion actually drops the tenant's database (executeTenantDeletion)",
        "3. Audit log records who requested deletion and when (immutable)",
        "4. Backups are marked for destruction (per Vercel/MongoDB policies)",
        "5. Document recovery procedure if deletion is contested",
      ],
      critical: true,
    },
    "Audit logging": {
      description: "Critical operations are logged for compliance",
      steps: [
        "1. All logins logged: timestamp, email, tenant, success/failure",
        "2. All sensitive data access logged (compensation views by role)",
        "3. Payroll runs logged (who triggered, when, success/failure)",
        "4. Tenant deletion logged (request, confirm, execution)",
        "5. All audit logs are append-only (never deleted or modified)",
      ],
      critical: true,
    },
    "Data inventory": {
      description: "Document what data is stored and where",
      steps: [
        "1. Create a data inventory: list all collections and sensitive fields",
        "2. Document data retention policy (how long is data kept)",
        "3. Document where backups are stored and how often",
        "4. Document PII types handled (SSN, gov ID, DOB, address, email)",
      ],
      critical: false,
    },
  },

  "Deployment & Operations": {
    "Environment variables locked down": {
      description: "Secrets are in Vercel encrypted env vars, never in code",
      steps: [
        "1. MONGODB_URI: secret, Vercel only",
        "2. JWT_PRIVATE_KEY: secret, Vercel only",
        "3. CSFLE_MASTER_KEY: secret, Vercel only",
        "4. INNGEST_SIGNING_KEY: secret, Vercel only",
        "5. Review .gitignore: .env.local and *.pem are ignored",
        "6. Run 'git ls-files' to confirm no .pem or .env files are tracked",
      ],
      critical: true,
    },
    "Dependencies audited": {
      description: "Regular dependency updates and security scanning",
      steps: [
        "1. Run npm audit, fix all high/critical vulnerabilities",
        "2. Update Next.js monthly (or immediately for security patches)",
        "3. Renovate or Dependabot enabled on GitHub for automatic PRs",
        "4. CI/CD pipeline runs npm audit on every PR",
        "5. Keep MongoDB driver up to date (currently ^6.8.0)",
      ],
      critical: true,
    },
    "Error handling": {
      description: "Production doesn't leak sensitive data in error responses",
      steps: [
        "1. Never return stack traces to clients (log them server-side only)",
        "2. Generic error messages: 'Something went wrong' not 'SSN field decryption failed'",
        "3. Distinguish between client errors (4xx) and server errors (5xx)",
        "4. Log detailed errors server-side via console.error or a logging service",
      ],
      critical: true,
    },
  },
};

/**
 * DEPLOYMENT RUNBOOK
 * ====================
 *
 * 1. FINAL TESTING (staging environment):
 *    [ ] Run full test suite locally
 *    [ ] Type-check: npx tsc --noEmit
 *    [ ] Lint: npm run lint
 *    [ ] Build: npm run build (with real, temporary test secrets)
 *    [ ] Manual smoke tests:
 *        - Super admin login + tenant provisioning
 *        - Company owner login + employee directory + org chart
 *        - HR admin authorization (can't see cross-dept comp)
 *        - Payroll run (check audit logs)
 *
 * 2. SECRETS SETUP (Vercel):
 *    [ ] Generate real RSA keypair for production (separate from CI stub)
 *    [ ] Generate CSFLE master key
 *    [ ] Add all secrets to Vercel project settings
 *    [ ] Do NOT test with real secrets locally (use test/sandbox secrets only)
 *
 * 3. DATABASE SETUP (MongoDB Atlas):
 *    [ ] Create production cluster (separate from staging)
 *    [ ] Enable encryption at rest
 *    [ ] Configure backups (daily snapshots, 30-day retention)
 *    [ ] Set up IP address whitelisting for Vercel
 *    [ ] Create app user with minimal roles (NOT admin)
 *    [ ] Test connectivity from Vercel
 *
 * 4. DEPLOYMENT (Vercel):
 *    [ ] Push to GitHub main branch
 *    [ ] Verify CI/CD pipeline passes (lint, type-check, build)
 *    [ ] Deploy to production via Vercel dashboard (or CLI)
 *    [ ] Run production smoke tests (from public URL)
 *    [ ] Monitor error logs for 24 hours
 *
 * 5. POST-DEPLOYMENT:
 *    [ ] Document deployment date and version in CHANGELOG
 *    [ ] Schedule quarterly security audit
 *    [ ] Schedule monthly backup recovery drill
 *    [ ] Schedule JWT key rotation (every 90 days)
 *
 * 6. INCIDENT RESPONSE:
 *    If a secret is exposed:
 *      [ ] Rotate immediately in Vercel env vars
 *      [ ] Invalidate all issued JWTs (issue logout to all sessions)
 *      [ ] If database password exposed: rotate in MongoDB Atlas
 *      [ ] Log the incident (GDPR requires breach notification within 72 hours)
 *
 *    If a data breach occurs:
 *      [ ] Isolate affected tenant's database
 *      [ ] Do NOT delete data (preserve for forensics)
 *      [ ] Notify affected customers within 24 hours
 *      [ ] Contact regulators if required (GDPR, state AG, etc.)
 */
