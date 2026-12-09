/**
 * E1 CHANGE — orchestration-store.ts
 *
 * Base: cdk/src/handlers/shared/orchestration-store.ts @ 681770d
 *
 * This file shows ONLY the diff to seedOrchestration. The original is
 * ~1230 lines. The single change:
 *
 *   Let seedOrchestration children carry optional child_status,
 *   child_task_id, and child_branch_name.
 *
 * WHY: when submitWithDependencies creates a new graph, predecessors
 * that are already running/completed need their actual status recorded.
 * Without this, seedOrchestration would mark them all 'ready' (no deps)
 * or 'blocked', and the reconciler's sweep would start DUPLICATE tasks
 * for predecessors that are already running.
 *
 * The change is backward-compatible: when these optional fields are
 * absent, the existing logic (ready if no deps, blocked otherwise)
 * applies.
 */

// ---- SubIssueNode — the input shape for seed/extend ----
// Original definition from linear-subissue-fetch.ts, extended with
// optional pre-set fields for E1.

export interface SubIssueNode {
  readonly id: string;
  readonly depends_on: readonly string[];
  readonly title?: string;
  readonly description?: string;
  readonly identifier?: string;
  readonly channel_metadata?: Readonly<Record<string, string>>;

  /**
   * E1 ADDITION: optional pre-set child status.
   * When set, seedOrchestration uses this instead of computing
   * ready/blocked from depends_on. Used for predecessors that are
   * already running ('released') or done ('succeeded').
   */
  readonly child_status?: 'ready' | 'blocked' | 'released' | 'succeeded';

  /**
   * E1 ADDITION: the task_id of an already-running/done predecessor.
   * Written to the child row so the ChildTaskIndex GSI resolves the
   * task back to its orchestration row on terminal events.
   */
  readonly child_task_id?: string;

  /**
   * E1 ADDITION: the branch name of an already-running/done predecessor.
   * Written so dependent children can stack on this branch.
   */
  readonly child_branch_name?: string;
}

// ---- The changed part of seedOrchestration ----

/**
 * Original seedOrchestration builds childRows like this (L518-534):
 *
 *   const childRows = children.map((c) => ({
 *     ...
 *     child_status: c.depends_on.length === 0 ? 'ready' : 'blocked',
 *     ...
 *   }));
 *
 * E1 changes the child_status line to:
 *
 *   child_status: c.child_status                     // E1: use pre-set if given
 *     ?? (c.depends_on.length === 0                  // E1: otherwise original logic
 *       ? 'ready' : 'blocked'),                      // E1
 *   ...(c.child_task_id && {                         // E1: stamp task_id if given
 *     child_task_id: c.child_task_id }),              // E1
 *   ...(c.child_branch_name && {                     // E1: stamp branch if given
 *     child_branch_name: c.child_branch_name }),      // E1
 *
 * This is the ENTIRE change to this 1230-line file.
 *
 * The full childRows mapping with the E1 change applied:
 */

/*
  const childRows: OrchestrationChildRow[] = children.map((c) => ({
    orchestration_id: orchestrationId,
    sub_issue_id: c.id,
    ...dualWrite('parent_issue_ref', 'parent_linear_issue_id', parentIssueRef),
    ...dualWrite('credentials_ref', 'linear_workspace_id', credentialsRef),
    repo,
    depends_on: c.depends_on,

    // ---- E1 CHANGE: 3 lines replace 1 line ----
    child_status: c.child_status                          // E1
      ?? (c.depends_on.length === 0 ? 'ready' : 'blocked'),  // E1 (original default)
    ...(c.child_task_id && { child_task_id: c.child_task_id }),            // E1
    ...(c.child_branch_name && { child_branch_name: c.child_branch_name }), // E1
    // ---- END E1 CHANGE ----

    ...(c.identifier !== undefined && dualWrite('display_id', 'linear_identifier', c.identifier)),
    ...(c.title !== undefined && { title: c.title }),
    ...(c.description !== undefined && c.description !== '' && { description: c.description }),
    ...(c.channel_metadata !== undefined && { channel_metadata: c.channel_metadata }),
    created_at: now,
    updated_at: now,
    ...(ttl !== undefined && { ttl }),
  }));
*/

// ---- Everything else in orchestration-store.ts is unchanged ----
//
// Exported functions (all unchanged):
//   deriveOrchestrationId(parentIssueRef) → string
//   seedOrchestration(params) → SeedOrchestrationResult
//   extendOrchestration(params) → ExtendOrchestrationResult
//   loadOrchestration(ddb, tableName, orchestrationId) → OrchestrationSnapshot | null
//   claimRollup(ddb, tableName, orchestrationId, now) → boolean
//   clearRollupClaim(ddb, tableName, orchestrationId, now) → void
//   refreshUnstartedText(ddb, tableName, existing, graph) → void
//   setChildOwnAttachments(ddb, tableName, orchestrationId, subIssueId, records, now) → void
//   findOrchestrationChildByBranch(ddb, tableName, indexName, branchName) → OrchestrationChildRow | null
//
// See the original file for full implementations.

// Re-export types so task-dependencies.ts can import them from here
// (matches the original module structure).
export type {
  OrchestrationChildRow,
  OrchestrationReleaseContext,
  SeedOrchestrationParams,
  SeedOrchestrationResult,
  ExtendOrchestrationResult,
  OrchestrationSnapshot,
  OrchestrationMeta,
  ChildStatus,
} from './orchestration-store-types';
