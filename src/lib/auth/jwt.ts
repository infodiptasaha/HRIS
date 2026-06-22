/**
 * Phase 2.3 — JWT Sign & Verify
 * ================================
 * Uses `jose` (Web Crypto API-based) rather than `jsonwebtoken` specifically
 * because Edge Middleware runs on the Edge runtime (V8 isolates), which does
 * NOT have Node's `crypto` module available. `jose` works identically on
 * both the Edge runtime (middleware.ts, verification only) and the Node
 * runtime (API routes, signing + verification), so there is exactly one
 * implementation of "what is a valid token" shared across both.
 *
 * ASYMMETRIC (RS256), NOT SYMMETRIC (HS256):
 * Verification only needs the PUBLIC key. This means middleware.ts — which
 * runs on every single request and is the most exposed piece of this stack
 * — never holds the private signing key in memory at all. Only the Node-
 * runtime login routes (which already require DB access and Atlas
 * credentials) hold the private key. A vulnerability in middleware that
 * leaked its in-memory secrets would leak the public key, which is
 * harmless by definition.
 */

import { SignJWT, jwtVerify, importPKCS8, importSPKI, type JWTPayload, type KeyLike } from "jose";
import type { DistributiveOmit, TokenClaims } from "@/types/jwt";

// ─── Key loading ────────────────────────────────────────────────────────────
//
// Keys are provided via environment variables as PEM strings with literal
// `\n` sequences (since most env var UIs, including Vercel's, don't accept
// real newlines cleanly in single-line fields). We un-escape them here.
//
// Generate a keypair with:
//   openssl genrsa -out private.pem 4096
//   openssl rsa -in private.pem -pubout -out public.pem
// Then put the FULL PEM contents (including BEGIN/END lines) into
// JWT_PRIVATE_KEY / JWT_PUBLIC_KEY, replacing real newlines with \n.

function getPem(envVar: string, name: string): string {
  const value = process.env[envVar];
  if (!value) {
    throw new Error(
      `Missing ${envVar} environment variable. Generate a keypair with ` +
        `openssl genrsa -out private.pem 4096 && openssl rsa -in private.pem ` +
        `-pubout -out public.pem, then set ${name} in .env.local / Vercel env vars.`
    );
  }
  return value.replace(/\\n/g, "\n");
}

const ISSUER = "hris-platform";
const ALG = "RS256";

// Cache imported CryptoKey objects at module scope — importing a key is
// relatively expensive; do it once per warm instance, not per request.
let cachedPrivateKey: KeyLike | null = null;
let cachedPublicKey: KeyLike | null = null;

async function getPrivateKey(): Promise<KeyLike> {
  if (!cachedPrivateKey) {
    const pem = getPem("JWT_PRIVATE_KEY", "JWT_PRIVATE_KEY");
    cachedPrivateKey = await importPKCS8(pem, ALG);
  }
  return cachedPrivateKey;
}

async function getPublicKey(): Promise<KeyLike> {
  if (!cachedPublicKey) {
    const pem = getPem("JWT_PUBLIC_KEY", "JWT_PUBLIC_KEY");
    cachedPublicKey = await importSPKI(pem, ALG);
  }
  return cachedPublicKey;
}

// ─── Token lifetimes ────────────────────────────────────────────────────────
//
// Short-lived by design. ABAC attributes (Phase 2.3, EmployeeTokenClaims)
// travel inside the token and can go stale — a short TTL bounds that
// staleness window. There is intentionally NO refresh-token / long-lived
// session in this Phase 2 pass; that is a deliberate scope cut, not an
// oversight — re-authentication on expiry is the simplest correct behavior
// until a refresh-token rotation flow is designed with its own threat model.

const ACCESS_TOKEN_TTL_SECONDS = {
  super_admin: 15 * 60, // 15 min — highest-privilege persona, shortest TTL
  company_owner: 30 * 60, // 30 min
  employee: 60 * 60, // 60 min — lowest privilege, longest-lived for UX
} as const;

// ─── Signing ────────────────────────────────────────────────────────────────

/**
 * Signs a JWT for any of the three personas. Only callable from the Node
 * runtime (API routes) — never from middleware.
 */
export async function signToken(
  claims: DistributiveOmit<TokenClaims, "iss" | "iat" | "exp">
): Promise<string> {
  const privateKey = await getPrivateKey();
  const ttl = ACCESS_TOKEN_TTL_SECONDS[claims.tokenType];
  const now = Math.floor(Date.now() / 1000);

  return new SignJWT({ ...claims } as unknown as JWTPayload)
    .setProtectedHeader({ alg: ALG })
    .setIssuer(ISSUER)
    .setAudience(claims.aud)
    .setSubject(claims.sub)
    .setIssuedAt(now)
    .setExpirationTime(now + ttl)
    .sign(privateKey);
}

// ─── Verification ───────────────────────────────────────────────────────────

export class TokenVerificationError extends Error {
  constructor(
    message: string,
    public readonly reason:
      | "expired"
      | "invalid_signature"
      | "invalid_issuer"
      | "invalid_audience"
      | "malformed"
  ) {
    super(message);
    this.name = "TokenVerificationError";
  }
}

/**
 * Verifies a JWT's signature, issuer, audience, and expiry. Does NOT check
 * tenant-subdomain consistency — that is the caller's responsibility
 * (middleware.ts does this immediately after calling this function), since
 * this function has no knowledge of the current request's host.
 *
 * Safe to call from BOTH Edge and Node runtimes — this is the entire point
 * of using `jose`.
 */
export async function verifyToken(
  token: string,
  expectedAudience: "super-admin-portal" | "tenant-portal"
): Promise<TokenClaims> {
  const publicKey = await getPublicKey();

  try {
    const { payload } = await jwtVerify(token, publicKey, {
      issuer: ISSUER,
      audience: expectedAudience,
    });
    return payload as unknown as TokenClaims;
  } catch (err) {
    // jose throws typed errors with a `.code` property; map them to our
    // own error type so callers (middleware) get an actionable reason
    // without needing to know jose's internal error taxonomy.
    const code = (err as { code?: string }).code;

    if (code === "ERR_JWT_EXPIRED") {
      throw new TokenVerificationError("Token has expired", "expired");
    }
    if (code === "ERR_JWS_SIGNATURE_VERIFICATION_FAILED") {
      throw new TokenVerificationError(
        "Token signature is invalid",
        "invalid_signature"
      );
    }
    if (code === "ERR_JWT_CLAIM_VALIDATION_FAILED") {
      const claim = (err as { claim?: string }).claim;
      if (claim === "aud") {
        throw new TokenVerificationError(
          "Token audience does not match this portal",
          "invalid_audience"
        );
      }
      if (claim === "iss") {
        throw new TokenVerificationError(
          "Token issuer is not recognized",
          "invalid_issuer"
        );
      }
    }

    throw new TokenVerificationError(
      "Token is malformed or could not be verified",
      "malformed"
    );
  }
}
