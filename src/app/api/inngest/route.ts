/**
 * Phase 4.4 — Inngest Webhook Handler
 * ======================================
 * POST /api/inngest
 *
 * Inngest sends webhook events to this endpoint. The Inngest SDK
 * verifies the signature, routes to the matching function, and executes it.
 *
 * This is the integration point between Next.js request/response and
 * Inngest's event bus. Users don't call this directly — Inngest does,
 * when an event matches a function's trigger.
 */

import { serve } from "inngest/next";
import { inngest } from "@/inngest/client";
import { processPayrollBatch, orchestratePayrollRun } from "@/inngest/functions";

export const { GET, POST, PUT } = serve({
  client: inngest,
  functions: [
    processPayrollBatch,
    orchestratePayrollRun,
  ],
});
