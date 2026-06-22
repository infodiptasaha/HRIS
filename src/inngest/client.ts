/**
 * Phase 4.1 — Inngest Client Setup
 * ==================================
 * Inngest is an event-driven background job platform. Instead of trying
 * to process 5,000 employees' payroll in a single 10-minute serverless
 * function (which would timeout), we:
 *
 *   1. Trigger an "hris/payroll.requested" event from an API route
 *   2. Inngest receives the event, automatically chunks it into smaller
 *      batches, and invokes our serverless functions for each batch
 *   3. Each function processes (e.g.) 100 employees, completes in < 60s,
 *      and reports progress back to Inngest
 *   4. Inngest orchestrates retries on failure, maintains a ledger of
 *      what succeeded/failed, and can resume from the last checkpoint
 *
 * This file initializes the Inngest client. Functions that respond to
 * events are defined in functions/ subdirectories per function, and the
 * webhook handler that receives Inngest's outbound calls is in
 * src/app/api/inngest/route.ts.
 */

import { Inngest } from "inngest";

export const inngest = new Inngest({
  id: "hris-platform",
  name: "HRIS Platform",
});
