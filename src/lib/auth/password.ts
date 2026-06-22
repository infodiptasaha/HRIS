/**
 * Phase 2 — Password Hashing
 * =============================
 * bcryptjs is used (pure-JS implementation) rather than native bcrypt
 * because Vercel serverless functions should avoid native Node addons
 * where possible — native bindings complicate the build/deploy pipeline
 * across different Lambda architectures (x86_64 vs arm64) and Vercel's
 * build environment. bcryptjs is slightly slower per-hash but this is a
 * login-time-only cost, not a hot path, so the trade-off is clearly worth
 * the deployment simplicity.
 *
 * Cost factor of 12 is a deliberate choice: high enough to be resistant to
 * offline brute-force at 2026 hardware speeds, low enough to keep p99
 * login latency reasonable on serverless (cold-start CPU is throttled
 * relative to a dedicated server, so excessive cost factors hurt UX more
 * here than on a traditional always-on backend).
 */

import bcrypt from "bcryptjs";

const SALT_ROUNDS = 12;

export async function hashPassword(plaintext: string): Promise<string> {
  return bcrypt.hash(plaintext, SALT_ROUNDS);
}

export async function verifyPassword(
  plaintext: string,
  hash: string
): Promise<boolean> {
  return bcrypt.compare(plaintext, hash);
}
