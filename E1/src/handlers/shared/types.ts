/**
 * E1 CHANGE — types.ts
 *
 * Base: cdk/src/handlers/shared/types.ts @ 681770d
 * Only the DIFF is shown. The original file has ~1600 lines; this file
 * contains the CreateTaskRequest interface with the new `depends_on` field
 * and the helper `isSuccess` predicate the dependency module needs.
 */

// ---- Existing type (unchanged, included for context) ----

export type ChannelSource = 'api' | 'webhook' | 'slack' | 'linear' | 'jira';

export interface TaskRecord {
  readonly task_id: string;
  readonly user_id: string;
  readonly team_ids?: readonly string[];
  readonly status: string;
  readonly repo?: string;
  readonly issue_number?: number;
  readonly workflow_ref?: string;
  readonly pr_number?: number;
  readonly task_description?: string;
  readonly branch_name: string;
  readonly max_turns?: number;
  readonly max_budget_usd?: number;
  readonly idempotency_key?: string;
  readonly channel_source: ChannelSource;
  readonly channel_metadata?: Record<string, string>;
  readonly status_created_at: string;
  readonly created_at: string;
  readonly updated_at: string;
  readonly build_passed?: boolean;
  readonly lint_passed?: boolean;
  readonly cost_usd?: number | string;
  readonly attachments?: readonly AttachmentRecord[];
  // orchestration fields (stamped by releaseChild on released children)
  readonly orchestration_id?: string;
}

export interface AttachmentRecord {
  readonly attachment_id: string;
  readonly type: string;
  readonly content_type: string;
  readonly filename: string;
  readonly s3_key?: string;
  readonly screening: { readonly status: string };
}

// ---- CHANGED: CreateTaskRequest — added depends_on ----

export interface CreateTaskRequest {
  readonly repo?: string;
  readonly issue_number?: number;
  readonly task_description?: string;
  readonly max_turns?: number;
  readonly max_budget_usd?: number;
  readonly workflow_ref?: string;
  readonly pr_number?: number;
  readonly attachments?: readonly unknown[];
  readonly trace?: boolean;
  readonly approval_timeout_s?: number;
  readonly initial_approvals?: readonly string[];
  readonly microvm_sleep_after_s?: number;

  /**
   * E1 NEW FIELD.
   * Task IDs this task depends on. The task is blocked until every
   * predecessor has succeeded (COMPLETED, build not failed, lint not
   * failed). Maximum 10, no duplicates, no empty arrays.
   *
   * When present, the request is routed to submitWithDependencies()
   * BEFORE idempotency/budget/guardrail checks and before any task
   * record is written — the orchestration engine owns the lifecycle.
   *
   * Constraints enforced at validation:
   *  - 1..10 elements, no duplicates
   *  - repo and task_description are required
   *  - issue_number, pr_number, attachments, max_turns, max_budget_usd,
   *    workflow_ref must NOT be set (releaseChild only forwards repo +
   *    description)
   */
  readonly depends_on?: readonly string[];
}

// ---- NEW: isSuccess predicate (used by task-dependencies and reconciler) ----

/**
 * Whether a task outcome counts as "succeeded" for dependency purposes.
 * COMPLETED alone is not enough — a PR that fails build or lint is not
 * a safe base for a dependent task to stack on.
 *
 * This matches the reconciler's existing `isSuccess` in
 * orchestration-reconcile.ts (#6).
 */
export function isSuccess(task: Pick<TaskRecord, 'status' | 'build_passed' | 'lint_passed'>): boolean {
  return (
    task.status === 'COMPLETED'
    && task.build_passed !== false
    && task.lint_passed !== false
  );
}

/**
 * Terminal statuses that mean the task will never succeed.
 */
export function isTerminalFailure(status: string): boolean {
  return status === 'FAILED' || status === 'CANCELLED' || status === 'TIMED_OUT';
}
