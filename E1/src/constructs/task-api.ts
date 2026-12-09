/**
 * E1 CHANGE — task-api.ts + agent.ts (CDK infrastructure)
 *
 * Base: cdk/src/constructs/task-api.ts + cdk/src/stacks/agent.ts @ 681770d
 *
 * Two small changes to wire ORCHESTRATION_TABLE_NAME into the
 * create-task Lambda, plus one IAM grant.
 */

// ============================================================
// FILE 1: cdk/src/constructs/task-api.ts
// ============================================================
//
// CHANGE 1: Add orchestrationTable to TaskApiProps
//
// Original TaskApiProps (L99-278) has no orchestrationTable.
// Add it as optional so non-dependency deployments are unaffected.

/*
  // ---- BEFORE (original, around L270) ----

  export interface TaskApiProps {
    // ... ~170 lines of existing props ...
    readonly orchestratorFunctionArn?: string;
  }

  // ---- AFTER (E1 change) ----

  export interface TaskApiProps {
    // ... ~170 lines of existing props (unchanged) ...
    readonly orchestratorFunctionArn?: string;

    // E1 ADDITION: orchestration table for task dependencies.
    // When set, the create-task Lambda gets ORCHESTRATION_TABLE_NAME
    // and grantReadWriteData so submitWithDependencies can read/write
    // the orchestration graph.
    readonly orchestrationTable?: dynamodb.ITable;                     // E1
  }
*/

// CHANGE 2: In the TaskApi construct, wire the env var + IAM grant.
//
// Original code creates createTaskFn around L380. After the existing
// environment variable block, add:

/*
  // ---- Inside the TaskApi construct, after createTaskFn definition ----

  // E1: Wire orchestration table for task dependencies
  if (props.orchestrationTable) {                                     // E1
    createTaskFn.addEnvironment(                                      // E1
      'ORCHESTRATION_TABLE_NAME',                                     // E1
      props.orchestrationTable.tableName,                             // E1
    );                                                                // E1
    props.orchestrationTable.grantReadWriteData(createTaskFn);        // E1
  }                                                                   // E1
*/


// ============================================================
// FILE 2: cdk/src/stacks/agent.ts
// ============================================================
//
// CHANGE 3: Pass orchestrationTable into new TaskApi(...)
//
// Original instantiation at L669:
//
//   const taskApi = new TaskApi(this, 'TaskApi', {
//     ...
//     orchestratorFunctionArn: lazyOrchestratorArn,
//   });
//
// E1 adds one line:

/*
  // ---- BEFORE (around L669) ----

  const taskApi = new TaskApi(this, 'TaskApi', {
    // ... existing props ...
    orchestratorFunctionArn: lazyOrchestratorArn,
  });

  // ---- AFTER (E1 change) ----

  const taskApi = new TaskApi(this, 'TaskApi', {
    // ... existing props (unchanged) ...
    orchestratorFunctionArn: lazyOrchestratorArn,
    orchestrationTable: orchestrationTable.table,                     // E1
  });
*/

// ============================================================
// SUMMARY OF IAM CHANGES
// ============================================================
//
// The only new IAM grant is:
//
//   orchestrationTable.grantReadWriteData(createTaskFn)
//
// This gives the create-task Lambda:
//   - dynamodb:GetItem (load predecessors' orchestration rows)
//   - dynamodb:PutItem (seed new orchestration rows)
//   - dynamodb:UpdateItem (claim predecessors, extend graph)
//   - dynamodb:Query (loadOrchestration)
//   - dynamodb:BatchWriteItem (putRows for seeding)
//
// The Lambda ALREADY has read/write on TaskTable (for the task record
// writes), so no new grant is needed there.
//
// The orchestrator Lambda and reconciler Lambda ALREADY have read/write
// on OrchestrationTable — no changes needed for the downstream release
// and reconciliation paths.
