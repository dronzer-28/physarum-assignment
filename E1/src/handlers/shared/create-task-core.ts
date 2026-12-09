/**
 * E1 CHANGE — create-task-core.ts
 *
 * Base: cdk/src/handlers/shared/create-task-core.ts @ 681770d
 *
 * This file shows ONLY the diff. The original is ~1100 lines. The single
 * change is an early return at the top of createTaskCore() that routes
 * requests with `depends_on` to submitWithDependencies().
 *
 * The intercept happens BEFORE:
 *  - idempotency check (the orchestration has its own idempotency)
 *  - budget admission (checked when the child is released)
 *  - guardrail screening (checked when the child is released)
 *  - task record write (the child gets one at release time)
 *  - orchestrator invoke (the reconciler drives the lifecycle)
 *
 * This is intentional: a dependent task should not consume budget or
 * undergo screening until it's actually going to run. The orchestration
 * engine handles all of that at release time via releaseChild →
 * createTaskCore (called WITHOUT depends_on, so it takes the normal path).
 */

import { submitWithDependencies } from './task-dependencies';
import type { CreateTaskRequest } from './types';
import type { APIGatewayProxyResult } from 'aws-lambda';

/**
 * Context for task creation — matches the original interface.
 */
export interface TaskCreationContext {
  readonly userId: string;
  readonly teamIds?: readonly string[];
  readonly channelSource: 'api' | 'webhook' | 'slack' | 'linear' | 'jira';
  readonly channelMetadata: Record<string, string>;
  readonly idempotencyKey?: string;
  readonly taskId?: string;
  readonly preScreenedAttachments?: readonly unknown[];
}

// ---- The original createTaskCore with the E1 addition ----

/**
 * Core task creation logic. The E1 change adds ~15 lines at the top.
 *
 * Lines marked with "// E1" are new. Everything else is unchanged from
 * the original 681770d.
 */
export async function createTaskCore(
  body: CreateTaskRequest,
  context: TaskCreationContext,
  requestId: string,
): Promise<APIGatewayProxyResult> {

  // =========================================================
  // E1 ADDITION — route depends_on to the orchestration engine
  // =========================================================
  //
  // This runs before EVERYTHING else: workflow resolution, repo
  // validation, idempotency, budget, guardrails, attachments, task
  // record write. The orchestration engine handles the full lifecycle.
  //
  // createTaskCore itself is passed to submitWithDependencies as a
  // parameter so the dependency module can call it at release time
  // (without depends_on) — no circular import.

  if (body.depends_on !== undefined) {                                // E1
    if (!process.env.ORCHESTRATION_TABLE_NAME) {                      // E1
      return {                                                        // E1
        statusCode: 503,                                              // E1
        headers: { 'Content-Type': 'application/json' },              // E1
        body: JSON.stringify({                                        // E1
          error: {                                                    // E1
            code: 'SERVICE_UNAVAILABLE',                              // E1
            message: 'Task dependencies are not configured.',         // E1
          },                                                          // E1
        }),                                                           // E1
      };                                                              // E1
    }                                                                 // E1
    return submitWithDependencies(body, context, requestId,           // E1
      createTaskCore);                                                // E1
  }                                                                   // E1

  // =========================================================
  // Original createTaskCore continues unchanged below...
  // =========================================================
  //
  // 1. Resolve workflow
  // 1a. Repo validation + onboarding gate
  // 2. Idempotency check
  // 2b. Fleet budget admission
  // 3. Guardrail screening
  // 3b. Attachment processing
  // 4. Generate identifiers
  // 5. Build task record
  // 6. Write task record
  // 7. Write task_created event
  // 8. Invoke orchestrator
  // 9. Return created task
  //
  // (omitted — see original file for the full ~1050 lines)

  throw new Error('Stub — this file shows only the E1 diff');
}
