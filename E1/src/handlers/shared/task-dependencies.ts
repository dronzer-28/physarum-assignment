/**
 * E1 NEW FILE — task-dependencies.ts
 *
 * Implements `submitWithDependencies`: the entry point for tasks with
 * `depends_on`. This is the ONLY new file in the E1 change set.
 *
 * Design decisions:
 *
 * 1. Dependencies live in the OrchestrationTable (the graph), not in
 *    TaskRecord. The orchestration engine already manages DAG lifecycle,
 *    exactly-once release, branch stacking and failure cascading for
 *    Linear/Jira sub-issues. E1 reuses all of that — the only new
 *    thing is a `depends_on` array on the API surface.
 *
 * 2. createTaskCore is passed as a parameter (not imported) so this
 *    module and create-task-core don't import each other. This matches
 *    the existing pattern in orchestration-release.ts.
 *
 * 3. A dependent task does NOT get a TaskRecord at submit time. The
 *    orchestration engine creates the TaskRecord via releaseChild when
 *    all predecessors have succeeded — exactly as it does for sub-issues
 *    today. The caller gets back an orchestration_id + node_id.
 *
 * 4. Predecessors that are already running are recorded as nodes with
 *    child_status='released' + their child_task_id/child_branch_name.
 *    Without this, seedOrchestration would mark them 'ready' and the
 *    sweep would start a duplicate task.
 */

import * as crypto from 'crypto';
import {
  type DynamoDBDocumentClient,
  GetCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import type { APIGatewayProxyResult } from 'aws-lambda';
import type { createTaskCore as CreateTaskCoreFn } from './create-task-core';
import {
  type CreateTaskRequest,
  type TaskRecord,
  isSuccess,
  isTerminalFailure,
} from './types';

// ---- Re-used types from the orchestration engine (unchanged) ----

import type {
  OrchestrationChildRow,
  OrchestrationReleaseContext,
  SeedOrchestrationParams,
  SeedOrchestrationResult,
  ExtendOrchestrationResult,
  OrchestrationSnapshot,
} from './orchestration-store';

import {
  deriveOrchestrationId,
  seedOrchestration,
  extendOrchestration,
  loadOrchestration,
} from './orchestration-store';

import { releaseReadyChildren } from './orchestration-release';

// ---- Validation constants ----

const MAX_DEPENDS_ON = 10;

/**
 * Fields that releaseChild does NOT forward to createTaskCore.
 * If the caller sets any of these alongside depends_on, the request
 * is rejected — they would be silently dropped when the child is
 * released, which is confusing and error-prone.
 */
const DISALLOWED_WITH_DEPENDS_ON = [
  'issue_number',
  'pr_number',
  'attachments',
  'max_turns',
  'max_budget_usd',
  'workflow_ref',
] as const;

// ---- Types ----

interface TaskCreationContext {
  readonly userId: string;
  readonly teamIds?: readonly string[];
  readonly channelSource: 'api';
  readonly channelMetadata: Record<string, string>;
  readonly idempotencyKey?: string;
}

interface SubmitWithDependenciesResult {
  readonly orchestration_id: string;
  readonly node_id: string;
  readonly status: 'blocked' | 'released';
  readonly task_id?: string;
}

// ---- Core implementation ----

/**
 * Submit a task that depends on other tasks.
 *
 * Called from createTaskCore when `depends_on` is present, BEFORE the
 * idempotency check, budget admission, guardrail screening, or task
 * record write — none of those happen here. The orchestration engine
 * owns the full lifecycle: it creates the TaskRecord via releaseChild
 * when all predecessors have succeeded.
 *
 * @param body    - the parsed request body (with depends_on)
 * @param context - auth context (user, channel)
 * @param requestId - trace id
 * @param createTaskCore - injected to avoid circular imports
 */
export async function submitWithDependencies(
  body: CreateTaskRequest,
  context: TaskCreationContext,
  requestId: string,
  createTaskCore: typeof CreateTaskCoreFn,
): Promise<APIGatewayProxyResult> {
  const ddb = makeDdbClient();
  const tableName = process.env.ORCHESTRATION_TABLE_NAME;
  const taskTableName = process.env.TASK_TABLE_NAME!;
  const dependsOn = body.depends_on!;

  // ---- 1. Validate the depends_on field ----

  if (!tableName) {
    return errorResponse(503, 'Dependency orchestration is not configured (ORCHESTRATION_TABLE_NAME missing).', requestId);
  }

  if (!body.repo || !body.task_description) {
    return errorResponse(400, 'repo and task_description are required when depends_on is set.', requestId);
  }

  if (dependsOn.length === 0) {
    return errorResponse(400, 'depends_on must not be empty. Omit the field for a task with no dependencies.', requestId);
  }

  if (dependsOn.length > MAX_DEPENDS_ON) {
    return errorResponse(400, `depends_on must have at most ${MAX_DEPENDS_ON} entries.`, requestId);
  }

  if (new Set(dependsOn).size !== dependsOn.length) {
    return errorResponse(400, 'depends_on must not contain duplicates.', requestId);
  }

  for (const field of DISALLOWED_WITH_DEPENDS_ON) {
    if ((body as Record<string, unknown>)[field] !== undefined) {
      return errorResponse(
        400,
        `${field} cannot be set when depends_on is present (releaseChild only forwards repo and task_description).`,
        requestId,
      );
    }
  }

  // ---- 2. Load and validate predecessors ----

  const predecessors: TaskRecord[] = [];
  for (const taskId of dependsOn) {
    const res = await ddb.send(new GetCommand({
      TableName: taskTableName,
      Key: { task_id: taskId },
      ConsistentRead: true,
    }));
    if (!res.Item) {
      return errorResponse(404, `Predecessor task ${taskId} not found.`, requestId);
    }
    const rec = res.Item as TaskRecord;
    if (rec.user_id !== context.userId) {
      return errorResponse(404, `Predecessor task ${taskId} not found.`, requestId);
    }
    if (rec.repo !== body.repo) {
      return errorResponse(400, `Predecessor task ${taskId} targets repo '${rec.repo}', not '${body.repo}'.`, requestId);
    }
    if (isTerminalFailure(rec.status) && !isSuccess(rec)) {
      return errorResponse(
        409,
        `Predecessor task ${taskId} has status '${rec.status}' — a dependent task can never start.`,
        requestId,
      );
    }
    predecessors.push(rec);
  }

  // ---- 3. Find or create the orchestration graph ----
  //
  // Each predecessor may already belong to a graph (from an earlier
  // depends_on submission or from a Linear/Jira epic). We need to
  // figure out whether we're joining an existing graph or starting one.

  const orchIds = new Set<string>();
  const predsWithOrchId: Array<{ rec: TaskRecord; orchId: string | undefined }> = [];

  for (const rec of predecessors) {
    const orchId =
      rec.orchestration_id
      ?? rec.channel_metadata?.orchestration_id
      ?? undefined;
    predsWithOrchId.push({ rec, orchId });
    if (orchId) orchIds.add(orchId);
  }

  let orchestrationId: string;
  let isNewGraph: boolean;

  if (orchIds.size === 0) {
    // No predecessor is in a graph yet → new graph.
    // parentIssueRef uses a deterministic key so the same depends_on
    // set always derives the same orchestration id.
    const sortedIds = [...dependsOn].sort();
    const parentIssueRef = `task:${sortedIds[0]}`;
    orchestrationId = deriveOrchestrationId(parentIssueRef);
    isNewGraph = true;
  } else if (orchIds.size === 1) {
    orchestrationId = [...orchIds][0];
    // Verify the existing graph's channel_source is 'api' (we don't
    // want to extend a Linear/Jira-owned graph via the API).
    const snapshot = await loadOrchestration(ddb, tableName, orchestrationId);
    if (snapshot && snapshot.meta.release_context.channel_source !== 'api') {
      return errorResponse(
        400,
        `Predecessor belongs to orchestration ${orchestrationId} which is owned by channel '${snapshot.meta.release_context.channel_source}', not 'api'.`,
        requestId,
      );
    }
    isNewGraph = !snapshot;
  } else {
    // Predecessors span multiple graphs → not supported.
    return errorResponse(
      400,
      `Predecessors belong to different orchestrations (${[...orchIds].join(', ')}). All predecessors must be in the same graph or in no graph.`,
      requestId,
    );
  }

  // ---- 4. Claim predecessors for the new graph ----
  //
  // For a NEW graph, stamp orchestration_id on each predecessor's
  // TaskRecord with a conditional write. This is the exactly-once
  // gate: if two concurrent submits race, only one wins the claims.

  if (isNewGraph) {
    for (const { rec } of predsWithOrchId) {
      const claimed = await claimPredecessor(ddb, taskTableName, rec.task_id, orchestrationId);
      if (!claimed) {
        // Another submit raced us. Re-read and retry once.
        const reread = await ddb.send(new GetCommand({
          TableName: taskTableName,
          Key: { task_id: rec.task_id },
          ConsistentRead: true,
        }));
        const updated = reread.Item as TaskRecord | undefined;
        const existingOrchId =
          updated?.orchestration_id
          ?? updated?.channel_metadata?.orchestration_id;
        if (existingOrchId === orchestrationId) {
          continue; // already claimed by us (idempotent)
        }
        return errorResponse(
          409,
          `Predecessor task ${rec.task_id} was concurrently claimed by another orchestration. Retry the request.`,
          requestId,
        );
      }
    }
  }

  // ---- 5. Build graph nodes and seed/extend ----

  const now = new Date().toISOString();
  const { ulid } = await import('ulid');
  const nodeId = ulid();
  const ttlEpoch = Math.floor(Date.now() / 1000) + 30 * 24 * 60 * 60; // 30 days

  // Build SubIssueNode-shaped objects for each predecessor + the new task.
  // Predecessors become nodes with no dependencies (they're already running/done).
  // The new task depends on all of them.

  const predecessorNodes = predecessors.map((rec) => ({
    id: rec.task_id,
    depends_on: [] as string[],
    title: rec.task_description?.slice(0, 200) ?? rec.task_id,
  }));

  const newTaskNode = {
    id: nodeId,
    depends_on: dependsOn as unknown as string[],
    title: body.task_description!.slice(0, 200),
    description: body.task_description,
  };

  const sortedIds = [...dependsOn].sort();
  const parentIssueRef = `task:${sortedIds[0]}`;

  if (isNewGraph) {
    // Seed a new orchestration with predecessors + the new task.
    // Key change from the original seedOrchestration: predecessors that
    // are already running/completed need child_status set to 'released'
    // or 'succeeded', NOT 'ready'. See the modified seedOrchestration
    // in orchestration-store.ts.
    const childrenForSeed = [
      ...predecessors.map((rec) => ({
        id: rec.task_id,
        depends_on: [] as string[],
        title: rec.task_description?.slice(0, 200),
        // E1 addition: pre-set status for already-running predecessors
        child_status: isSuccess(rec) ? 'succeeded' as const : 'released' as const,
        child_task_id: rec.task_id,
        child_branch_name: rec.branch_name,
      })),
      {
        id: nodeId,
        depends_on: [...dependsOn],
        title: body.task_description!.slice(0, 200),
        description: body.task_description,
      },
    ];

    const releaseContext: OrchestrationReleaseContext = {
      platform_user_id: context.userId,
      channel_source: 'api',
    };

    await seedOrchestration({
      ddb,
      tableName,
      parentIssueRef,
      credentialsRef: context.userId,
      repo: body.repo,
      children: childrenForSeed,
      now,
      ttl: ttlEpoch,
      releaseContext,
    });
  } else {
    // Extend an existing orchestration with the new task node.
    // Predecessors are already in the graph (they have the orchId).
    const graphNodes = [
      ...predecessorNodes,
      newTaskNode,
    ];

    const result = await extendOrchestration({
      ddb,
      tableName,
      parentIssueRef,
      credentialsRef: context.userId,
      repo: body.repo,
      graph: graphNodes,
      now,
      ttl: ttlEpoch,
    });

    if (result.rejected) {
      return errorResponse(400, `Graph rejected: ${result.rejected.message}`, requestId);
    }
  }

  // ---- 6. Release the new task immediately if all predecessors succeeded ----

  let releasedTaskId: string | undefined;
  const allPredecessorsSucceeded = predecessors.every(isSuccess);

  if (allPredecessorsSucceeded) {
    // All deps are done — release now. Reload the graph to get the
    // full child set (needed for base branch resolution).
    const snapshot = await loadOrchestration(ddb, tableName, orchestrationId);
    if (snapshot) {
      const newRow = snapshot.children.find((c) => c.sub_issue_id === nodeId);
      if (newRow && (newRow.child_status === 'ready' || newRow.child_status === 'blocked')) {
        const results = await releaseReadyChildren(
          ddb,
          tableName,
          [newRow],
          snapshot.meta.release_context,
          createTaskCore,
          now,
          snapshot.children,
          'main',
        );
        const released = results.find((r) => r.subIssueId === nodeId);
        if (released?.kind === 'released') {
          releasedTaskId = released.taskId;
        }
        if (released?.kind === 'create_failed_terminal') {
          return {
            statusCode: released.statusCode,
            headers: { 'Content-Type': 'application/json' },
            body: released.body,
          };
        }
      }
    }
  }

  // ---- 7. Return 202 Accepted ----

  const responseBody: SubmitWithDependenciesResult = {
    orchestration_id: orchestrationId,
    node_id: nodeId,
    status: releasedTaskId ? 'released' : 'blocked',
    ...(releasedTaskId && { task_id: releasedTaskId }),
  };

  return {
    statusCode: 202,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ data: responseBody }),
  };
}

// ---- Helpers ----

/**
 * Claim a predecessor for a new orchestration by atomically stamping
 * orchestration_id on its TaskRecord. Returns false if the condition
 * fails (another orchestration got there first).
 */
async function claimPredecessor(
  ddb: DynamoDBDocumentClient,
  tableName: string,
  taskId: string,
  orchestrationId: string,
): Promise<boolean> {
  try {
    await ddb.send(new UpdateCommand({
      TableName: tableName,
      Key: { task_id: taskId },
      UpdateExpression: 'SET orchestration_id = :oid',
      ConditionExpression: 'attribute_not_exists(orchestration_id) OR orchestration_id = :oid',
      ExpressionAttributeValues: { ':oid': orchestrationId },
    }));
    return true;
  } catch (err) {
    if ((err as { name?: string })?.name === 'ConditionalCheckFailedException') {
      return false;
    }
    throw err;
  }
}

function errorResponse(statusCode: number, message: string, requestId: string): APIGatewayProxyResult {
  return {
    statusCode,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      error: { code: 'DEPENDENCY_ERROR', message },
      request_id: requestId,
    }),
  };
}

function makeDdbClient(): DynamoDBDocumentClient {
  // In production this uses the shared DDB Document client from ua.ts.
  // Shown inline here for standalone clarity.
  const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
  const { DynamoDBDocumentClient: DocClient } = require('@aws-sdk/lib-dynamodb');
  return DocClient.from(new DynamoDBClient({}));
}
