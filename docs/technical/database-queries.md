# APP Database Operator Queries

> **Audience:** Operators and maintainers inspecting the authoritative APP
> Database.

This guide is intentionally **read-only**. Query the database to inspect state,
then use the [Sync CLI](./cli-commands.md) for schedule and Bootstrap lifecycle
changes. Never edit Trigger, Action, Result, mapping, schedule, polling, Sync
Run, or review rows by hand.

## Open the database

From the repository root:

```bash
./scripts/query-buffer.sh
```

The script uses `APP_CONNECTION_STRING` when set and otherwise opens
`.data/app.db`. Stop or back up the Engine before copying the SQLite file for a
diagnostic workspace.

Avoid copying raw external System payloads into shared logs or tickets. Record
IDs, counts, phases, Result states, and sanitized error messages are normally
sufficient.

## TAR lifecycle

Show recent Triggers:

```sql
SELECT id, source_system, event_type, status, processing_attempts,
       processing_error, created_at, processing_started_at
FROM triggers
ORDER BY created_at DESC
LIMIT 20;
```

Inspect one Trigger and its destination Actions:

```sql
SELECT action.id, action.transaction_id, action.target_system,
       action.operation, action.status, action.delivery_attempts,
       action.created_at, action.updated_at
FROM actions AS action
WHERE action.transaction_id = 'trigger-id-here'
ORDER BY action.action_index;
```

Inspect the current Result for one Action:

```sql
SELECT result.transaction_id, result.action_index, result.status,
       result.http_status, result.message, result.created_at
FROM results AS result
WHERE result.transaction_id = 'trigger-id-here'
ORDER BY result.action_index;
```

Summarize Trigger and Action states:

```sql
SELECT status, COUNT(*) AS trigger_count
FROM triggers
GROUP BY status
ORDER BY status;

SELECT status, COUNT(*) AS action_count
FROM actions
GROUP BY status
ORDER BY status;
```

Inspect webhook deduplication:

```sql
SELECT source_system, source_id, seen_at
FROM dedup_cache
ORDER BY seen_at DESC
LIMIT 20;
```

## Sync Schedule and Sync Run

Inspect registered schedules:

```sql
SELECT process_name, enabled, time_zone, bootstrap_policy, recurrence,
       next_due_at, active_run_id, lease_owner, lease_expires_at
FROM sync_schedules
ORDER BY process_name;
```

Use `sync schedule inspect --process <name>` for the operator-safe derived view
of due state and the effective Bootstrap gate. When Bootstrap is waiting at
`AWAITING_START`, this inspection also reports the exact start command.

```bash
npm run sync --workspace @niceandjunky/bridgekit-example -- \
  schedule inspect --process hr-employees-learning
```

Inspect recent scheduled and manual runs:

```sql
SELECT id, process_name, scheduled_occurrence_at, phase,
       attempts, trigger_id, lease_owner, lease_expires_at, error_message,
       created_at, updated_at, completed_at
FROM sync_runs
ORDER BY scheduled_occurrence_at DESC
LIMIT 20;
```

A Sync Run becomes a durable request before a worker claims it. `active_run_id`
and lease columns identify worker claim ownership; an unleased run is not proof
that it completed or failed. Operators must not clear leases, change phases, or
claim a run directly.

Inspect Poll Runs:

```sql
SELECT id, sync_run_id, system_id, entity_id, status, record_count,
       error_message, started_at, completed_at
FROM polling_runs
ORDER BY started_at DESC
LIMIT 20;
```

Inspect snapshot completeness by count without selecting raw record payloads:

```sql
SELECT system_id, entity_id, status,
       COUNT(*) AS snapshot_count,
       SUM(record_count) AS record_count
FROM polling_runs
GROUP BY system_id, entity_id, status
ORDER BY system_id, entity_id, status;
```

Inspect Reconciliation Runs:

```sql
SELECT id, source_system_id, target_system_id, entity_id, status,
       matched_count, unmapped_count, pending_manual_review_count,
       policy_satisfied, status_message, started_at, completed_at
FROM reconciliation_runs
ORDER BY started_at DESC
LIMIT 20;
```

Inspect reconciliation outcomes without exposing transfer payloads:

```sql
SELECT sync_run_id, system_id, entity_id, reconciliation_state,
       COUNT(*) AS record_count
FROM sync_logs
GROUP BY sync_run_id, system_id, entity_id, reconciliation_state
ORDER BY sync_run_id DESC, system_id, entity_id, reconciliation_state;
```

## Sync Bootstrap

Prefer the CLI for current lifecycle interpretation:

```bash
npm run sync --workspace @niceandjunky/bridgekit-example -- \
  bootstrap status --process hr-employees-learning

npm run sync --workspace @niceandjunky/bridgekit-example -- \
  bootstrap cases --process hr-employees-learning
```

If status or schedule inspection reports `AWAITING_START`, use the CLI to
commit the operator-owned gate. Do not update `sync_bootstrap_runs` directly:

```bash
npm run sync --workspace @niceandjunky/bridgekit-example -- \
  bootstrap start --process hr-employees-learning \
  --bootstrap-run-id bootstrap-run-id-here
```

The command changes only the durable start phase; Source System and Destination
System polling remains worker-owned.

Inspect recent Bootstrap occurrences:

```sql
SELECT id, process_name, sync_run_id, status,
       source_polling_run_id, target_polling_run_id,
       delivery_status, delivery_error,
       activated_at, error_message, started_at, completed_at
FROM sync_bootstrap_runs
ORDER BY started_at DESC
LIMIT 20;
```

Inspect one Bootstrap run's exact snapshot evidence:

```sql
SELECT id, process_name, status,
       source_polling_run_id, target_polling_run_id,
       activated_source_polling_run_id,
       activated_target_polling_run_id,
       activated_by, activated_at
FROM sync_bootstrap_runs
WHERE id = 'bootstrap-run-id-here';
```

Inspect review cases and decision evidence:

```sql
SELECT id, bootstrap_run_id, system_id, external_id, reason, outcome,
       state, required_for_activation, snapshot_status,
       candidate_ids, proposal, decision, reviewer,
       decision_reason, decided_at, approval_valid
FROM sync_bootstrap_review_cases
WHERE bootstrap_run_id = 'bootstrap-run-id-here'
ORDER BY created_at;
```

Find the oldest unresolved review case:

```sql
SELECT id, source, sync_run_id, reason, created_at
FROM (
  SELECT id, 'NORMAL_SYNC' AS source, sync_run_id,
         reconciliation_state AS reason, created_at
  FROM sync_logs
  WHERE reconciliation_state = 'PENDING_MANUAL_REVIEW'

  UNION ALL

  SELECT review.id, 'BOOTSTRAP' AS source, bootstrap.sync_run_id,
         review.reason, review.created_at
  FROM sync_bootstrap_review_cases AS review
  JOIN sync_bootstrap_runs AS bootstrap
    ON bootstrap.id = review.bootstrap_run_id
  WHERE review.state = 'OPEN'
)
ORDER BY created_at
LIMIT 1;
```

These queries are diagnostic only. Approve, reject, classify, refresh, and apply
through the CLI so the Engine can enforce revision, snapshot freshness, phase
preconditions, and atomic TAR completion.

## Action Delivery

Inspect current Action and Result states:

```sql
SELECT action.transaction_id, action.id AS action_id, action.action_index,
       action.target_system, action.operation, action.status AS action_status,
       result.status AS result_status, result.message,
       action.delivery_attempts
FROM actions AS action
LEFT JOIN results AS result
  ON result.transaction_id = action.transaction_id
 AND result.action_index = action.action_index
ORDER BY action.updated_at DESC
LIMIT 50;
```

Inspect ambiguous attempts:

```sql
SELECT action_id, attempt_number, phase, status, ambiguous, http_status,
       message, created_at
FROM action_delivery_attempts
WHERE ambiguous = 1
ORDER BY created_at DESC;
```

Do not change an Action status, Result, attempt counter, retry time, or mapping
to force delivery. The Action Delivery worker owns retries and recovery.

## Health and schema inspection

List Engine tables:

```sql
SELECT name
FROM sqlite_schema
WHERE type = 'table'
  AND name NOT LIKE 'sqlite_%'
ORDER BY name;
```

For the runtime meaning of state values, lease ownership, retries, and
retention, use the [runtime guide](./runtime.md).
