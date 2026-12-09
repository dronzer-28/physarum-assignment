/**
 * E1 NOTE — orchestration-release.ts
 *
 * Base: cdk/src/handlers/shared/orchestration-release.ts @ 681770d
 *
 * THIS FILE IS UNCHANGED by E1. It is included for reference because
 * task-dependencies.ts imports releaseReadyChildren from it.
 *
 * The existing releaseChild + releaseReadyChildren already handle
 * everything E1 needs:
 *
 *  - Exactly-once release via flip-then-create (atomic DDB claim)
 *  - Branch stacking via selectBaseBranch (1 pred → stack, N → merge)
 *  - Failure cascading via applyTerminalCreateFailures
 *  - Concurrency throttling via maxToRelease
 *
 * The only reason E1 calls releaseReadyChildren at all is for the
 * "release now if all predecessors already succeeded" fast path in
 * submitWithDependencies. The normal case (predecessors still running)
 * leaves the node 'blocked' and the existing reconciler
 * (orchestration-reconcile.ts, driven by TaskTable stream) handles
 * the release when predecessors finish.
 *
 * Key exported functions (signatures unchanged):
 *
 *   releaseChild(params: ReleaseChildParams) → ReleaseChildResult
 *   releaseReadyChildren(ddb, tableName, rows, releaseContext,
 *     createTaskCore, now, allChildren?, defaultBranch?, maxToRelease?)
 *     → readonly ReleaseChildReadyResult[]
 *   applyTerminalCreateFailures(ddb, tableName, orchestrationId,
 *     children, results, now) → readonly OrchestrationChildRow[]
 *   readConcurrencyBudget(ddb, concurrencyTableName, userId, max)
 *     → number
 *
 * See original file for full implementations (~960 lines).
 */

export type { ReleaseChildResult, ReleaseChildReadyResult } from './orchestration-release-types';
