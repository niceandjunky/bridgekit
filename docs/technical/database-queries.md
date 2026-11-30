# APP Database Operator Queries

> **Audience:** Operators and maintainers using the CLI and the authoritative APP
> Database.

## Open the database

From the repository root:

```bash
./scripts/query-buffer.sh
```

The script uses `APP_CONNECTION_STRING` when set and otherwise opens
`.data/app.db`.

## Current useful queries

Show recent Triggers:

```sql
SELECT * FROM triggers ORDER BY created_at DESC LIMIT 10;
```

Summarize Trigger states:

```sql
SELECT status, COUNT(*) FROM triggers GROUP BY status;
```

Inspect a specific transaction:

```sql
SELECT * FROM triggers WHERE id = 'transaction-id-here';
```

Inspect webhook deduplication history:

```sql
SELECT * FROM dedup_cache ORDER BY seen_at DESC LIMIT 10;
```

Inspect the authoritative TAR relationships:

```sql
SELECT *
FROM actions
WHERE transaction_id = 'transaction-id-here'
ORDER BY action_index;

SELECT *
FROM results
WHERE transaction_id = 'transaction-id-here'
ORDER BY action_index;
```

Inspect one Trigger table definition:

```sql
.schema triggers
```

Exit SQLite:

```text
.quit
```

## Current Poll & Sync queries

The concrete `hr-employees-learning` HR-to-Learning process is Current after
bootstrap activation. Generic Poll & Sync process management remains Planned;
these queries describe the implemented process and schema.

Inspect schedule state:

```sql
SELECT process_name, enabled, time_zone, next_due_at, active_run_id,
       lease_owner, lease_expires_at
FROM sync_schedules
ORDER BY next_due_at;
```

Inspect recent runs by phase:

```sql
SELECT id, process_name, scheduled_occurrence_at, phase, attempts,
       lease_owner, lease_expires_at, error_message,
       created_at, updated_at, completed_at
FROM sync_runs
ORDER BY scheduled_occurrence_at DESC
LIMIT 20;
```

Inspect complete, collecting, and failed snapshot counts without selecting raw
Employee payloads:

```sql
SELECT system_id, entity_id, status,
       COUNT(*) AS snapshot_count,
       SUM(record_count) AS record_count
FROM polling_runs
GROUP BY system_id, entity_id, status
ORDER BY system_id, entity_id, status;
```

Inspect Action outcomes and retry state:

```sql
SELECT action.status AS action_status,
       result.status AS result_status,
       COUNT(*) AS action_count
FROM actions AS action
LEFT JOIN results AS result
  ON result.transaction_id = action.transaction_id
 AND result.action_index = action.action_index
GROUP BY action.status, result.status
ORDER BY action_status, result_status;

SELECT COUNT(DISTINCT action_id) AS ambiguous_action_count
FROM action_delivery_attempts
WHERE ambiguous = 1;
```

Inspect the oldest unresolved normal or bootstrap review case:

```sql
SELECT id, sync_run_id, source, reason, created_at
FROM (
  SELECT id, sync_run_id, 'NORMAL_SYNC' AS source,
         reconciliation_state AS reason, created_at
  FROM sync_logs
  WHERE reconciliation_state = 'PENDING_MANUAL_REVIEW'
  UNION ALL
  SELECT review.id, bootstrap.sync_run_id, 'BOOTSTRAP' AS source,
         review.reason, review.created_at
  FROM sync_bootstrap_review_cases AS review
  JOIN sync_bootstrap_runs AS bootstrap
    ON bootstrap.id = review.bootstrap_run_id
  WHERE review.state = 'OPEN'
)
ORDER BY created_at
LIMIT 1;
```

Inspect a bootstrap report:

```sql
SELECT state, outcome, COUNT(*) AS record_count
FROM sync_bootstrap_review_cases
WHERE bootstrap_run_id = 'bootstrap-run-id-here'
GROUP BY state, outcome
ORDER BY state, outcome;
```

Inspect unresolved manual review:

```sql
SELECT id, bootstrap_run_id, system_id, external_id, reason, created_at
FROM sync_bootstrap_review_cases
WHERE state = 'OPEN'
ORDER BY created_at;
```

Inspect the exact snapshots and generated-record evidence for one bootstrap:

```sql
SELECT r.id, r.process_name, r.status,
       r.source_polling_run_id, r.target_polling_run_id,
       r.activated_source_polling_run_id,
       r.activated_target_polling_run_id,
       r.activated_by, r.activated_at
FROM sync_bootstrap_runs AS r
WHERE r.id = 'bootstrap-run-id-here';

SELECT c.system_id, c.external_id, c.reason, c.outcome,
       c.required_for_activation, c.snapshot_status, c.state,
       c.evidence, c.proposal, c.decision, c.reviewer,
       c.decision_reason, c.decided_at,
       c.approved_source_polling_run_id,
       c.approved_target_polling_run_id, c.approval_valid
FROM sync_bootstrap_review_cases AS c
WHERE c.bootstrap_run_id = 'bootstrap-run-id-here'
ORDER BY c.system_id, c.external_id;
```

The `systemRecordId` and candidate `systemRecordId` values in `evidence` are the
generated IDs owned by each external System. `employeeId`, email, and names are
matching evidence only; never use `employeeId` as the System Mapping key.

Approve one generated HR-to-Learning pairing only after checking the evidence.
The guard requires both sides of the exact current pairing:

```sql
BEGIN IMMEDIATE;
WITH selected AS (
  SELECT id
  FROM sync_bootstrap_review_cases
  WHERE bootstrap_run_id = 'bootstrap-run-id-here'
    AND (
      (system_id = 'system-hr' AND external_id = 'hr-record-id-here'
       AND EXISTS (
         SELECT 1 FROM json_each(candidate_ids)
         WHERE value = 'learning-record-id-here'
       ))
      OR
      (system_id = 'system-learning'
       AND external_id = 'learning-record-id-here'
       AND EXISTS (
         SELECT 1 FROM json_each(candidate_ids)
         WHERE value = 'hr-record-id-here'
       ))
    )
)
UPDATE sync_bootstrap_review_cases
SET state = CASE
      WHEN json_array_length(candidate_ids) =
        COALESCE(json_array_length(
          json_extract(proposal, '$.pairingDecisions')
        ), 0) + 1
      THEN 'RESOLVED'
      ELSE 'OPEN'
    END,
    decision = 'APPROVE_MAPPING',
    reviewer = 'operator-name-here',
    decision_reason = 'verified reason here',
    decided_at = CURRENT_TIMESTAMP,
    approval_valid = CASE
      WHEN json_array_length(candidate_ids) =
        COALESCE(json_array_length(
          json_extract(proposal, '$.pairingDecisions')
        ), 0) + 1
      THEN 1
      ELSE 0
    END,
    approved_source_polling_run_id = (
      SELECT source_polling_run_id
      FROM sync_bootstrap_runs
      WHERE id = 'bootstrap-run-id-here'
    ),
    approved_target_polling_run_id = (
      SELECT target_polling_run_id
      FROM sync_bootstrap_runs
      WHERE id = 'bootstrap-run-id-here'
    ),
    proposal = json_set(
      proposal,
      '$.approvedSourceSystemRecordId', 'hr-record-id-here',
      '$.approvedTargetSystemRecordId', 'learning-record-id-here',
      '$.mappingKey', 'System Record ID',
      '$.pairingDecisions',
      json_insert(
        COALESCE(json_extract(proposal, '$.pairingDecisions'), json('[]')),
        '$[#]',
        json_object(
          'sourceSystemRecordId', 'hr-record-id-here',
          'targetSystemRecordId', 'learning-record-id-here',
          'decision', 'APPROVE_MAPPING',
          'reviewer', 'operator-name-here',
          'reason', 'verified reason here'
        )
      )
    ),
    updated_at = CURRENT_TIMESTAMP
WHERE id IN selected
  AND (SELECT COUNT(*) FROM selected) = 2
  AND required_for_activation = 1
  AND snapshot_status = 'CURRENT'
  AND NOT EXISTS (
    SELECT 1
    FROM json_each(COALESCE(
      json_extract(proposal, '$.pairingDecisions'),
      json('[]')
    ))
    WHERE json_extract(value, '$.sourceSystemRecordId') =
        'hr-record-id-here'
      AND json_extract(value, '$.targetSystemRecordId') =
        'learning-record-id-here'
  );
SELECT changes() AS recorded_case_count;
UPDATE sync_bootstrap_outcomes
SET proposal = json_set(
  proposal,
  '$.approvedMapping',
  json_object(
    'sourceSystemRecordId', 'hr-record-id-here',
    'targetSystemRecordId', 'learning-record-id-here',
    'mappingKey', 'System Record ID'
  )
)
WHERE bootstrap_run_id = 'bootstrap-run-id-here'
  AND (
    (system_id = 'system-hr' AND external_id = 'hr-record-id-here')
    OR
    (system_id = 'system-learning'
     AND external_id = 'learning-record-id-here')
  );
-- COMMIT only when recorded_case_count is 2; otherwise ROLLBACK.
```

Reject an exact pairing with the same two-row selection guard. Preserve the
pairing decision in `proposal`; do not turn a rejection into an approved mapping:

```sql
BEGIN IMMEDIATE;
WITH selected AS (
  SELECT id
  FROM sync_bootstrap_review_cases
  WHERE bootstrap_run_id = 'bootstrap-run-id-here'
    AND (
      (system_id = 'system-hr' AND external_id = 'hr-record-id-here'
       AND EXISTS (
         SELECT 1 FROM json_each(candidate_ids)
         WHERE value = 'learning-record-id-here'
       ))
      OR
      (system_id = 'system-learning'
       AND external_id = 'learning-record-id-here'
       AND EXISTS (
         SELECT 1 FROM json_each(candidate_ids)
         WHERE value = 'hr-record-id-here'
       ))
    )
)
UPDATE sync_bootstrap_review_cases
SET state = CASE
      WHEN json_array_length(candidate_ids) =
        COALESCE(json_array_length(
          json_extract(proposal, '$.pairingDecisions')
        ), 0) + 1
      THEN 'RESOLVED'
      ELSE 'OPEN'
    END,
    decision = CASE
      WHEN EXISTS (
        SELECT 1
        FROM json_each(COALESCE(
          json_extract(proposal, '$.pairingDecisions'),
          json('[]')
        ))
        WHERE json_extract(value, '$.decision') = 'APPROVE_MAPPING'
      ) THEN 'APPROVE_MAPPING'
      ELSE 'REJECT_PAIRING'
    END,
    reviewer = 'operator-name-here',
    decision_reason = 'rejected pairing reason here',
    decided_at = CURRENT_TIMESTAMP,
    approval_valid = CASE
      WHEN json_array_length(candidate_ids) =
        COALESCE(json_array_length(
          json_extract(proposal, '$.pairingDecisions')
        ), 0) + 1
      THEN 1
      ELSE 0
    END,
    approved_source_polling_run_id = (
      SELECT source_polling_run_id
      FROM sync_bootstrap_runs
      WHERE id = 'bootstrap-run-id-here'
    ),
    approved_target_polling_run_id = (
      SELECT target_polling_run_id
      FROM sync_bootstrap_runs
      WHERE id = 'bootstrap-run-id-here'
    ),
    proposal = json_set(
      proposal,
      '$.pairingDecisions',
      json_insert(
        COALESCE(json_extract(proposal, '$.pairingDecisions'), json('[]')),
        '$[#]',
        json_object(
          'sourceSystemRecordId', 'hr-record-id-here',
          'targetSystemRecordId', 'learning-record-id-here',
          'decision', 'REJECT_PAIRING',
          'reviewer', 'operator-name-here',
          'reason', 'rejected pairing reason here'
        )
      )
    ),
    updated_at = CURRENT_TIMESTAMP
WHERE id IN selected
  AND (SELECT COUNT(*) FROM selected) = 2
  AND required_for_activation = 1
  AND snapshot_status = 'CURRENT'
  AND NOT EXISTS (
    SELECT 1
    FROM json_each(COALESCE(
      json_extract(proposal, '$.pairingDecisions'),
      json('[]')
    ))
    WHERE json_extract(value, '$.sourceSystemRecordId') =
        'hr-record-id-here'
      AND json_extract(value, '$.targetSystemRecordId') =
        'learning-record-id-here'
  );
SELECT changes() AS rejected_case_count;
UPDATE sync_bootstrap_outcomes
SET proposal = json_remove(proposal, '$.approvedMapping')
WHERE bootstrap_run_id = 'bootstrap-run-id-here'
  AND json_extract(
    proposal,
    '$.approvedMapping.targetSystemRecordId'
  ) = 'learning-record-id-here'
  AND (
    (system_id = 'system-hr' AND external_id = 'hr-record-id-here')
    OR
    (system_id = 'system-learning'
     AND external_id = 'learning-record-id-here')
  );
-- COMMIT only when rejected_case_count is 2; otherwise ROLLBACK.
```

For a multi-candidate record, reject every unselected pairing and approve exactly
one pairing. Do not bypass the aggregate case readiness check by manually setting
the bootstrap run state.

To classify a Learning-only row, update only its exact `UNMANAGED` case:

```sql
BEGIN IMMEDIATE;
UPDATE sync_bootstrap_review_cases
SET state = 'RESOLVED',
    decision = 'CLASSIFY_LEARNING_ONLY',
    reviewer = 'operator-name-here',
    decision_reason = 'no exclusive ownership reason here',
    decided_at = CURRENT_TIMESTAMP,
    approval_valid = 1,
    approved_source_polling_run_id = (
      SELECT source_polling_run_id
      FROM sync_bootstrap_runs
      WHERE id = 'bootstrap-run-id-here'
    ),
    approved_target_polling_run_id = (
      SELECT target_polling_run_id
      FROM sync_bootstrap_runs
      WHERE id = 'bootstrap-run-id-here'
    ),
    proposal = json_set(
      proposal,
      '$.approvedClassification', 'UNMANAGED'
    ),
    updated_at = CURRENT_TIMESTAMP
WHERE bootstrap_run_id = 'bootstrap-run-id-here'
  AND system_id = 'system-learning'
  AND external_id = 'learning-record-id-here'
  AND outcome = 'UNMANAGED'
  AND required_for_activation = 1
  AND snapshot_status = 'CURRENT';
SELECT changes() AS resolved_cases;
UPDATE sync_bootstrap_outcomes
SET proposal = json_set(
  proposal,
  '$.approvedClassification',
  'UNMANAGED'
)
WHERE bootstrap_run_id = 'bootstrap-run-id-here'
  AND system_id = 'system-learning'
  AND external_id = 'learning-record-id-here'
  AND outcome = 'UNMANAGED';
-- COMMIT only when resolved_cases is 1; otherwise ROLLBACK.
```

Refreshing either side is a new bootstrap snapshot operation, not a hand edit to
`polling_runs` or `sync_logs`. Refreshing HR with the retained Learning snapshot,
or Learning with the retained HR snapshot, recalculates outcomes and transfer
proposals. It leaves prior identity decisions queryable but marks their exact
snapshot approval invalid until the pairing is reviewed again.

Invoke the existing bootstrap operation with configured sources and one of the
explicit refresh selections:

```ts
await runEmployeeBootstrap({
  appDatabase,
  hrEmployeeSource,
  learningEmployeeSource,
  bootstrapRunId: 'bootstrap-run-id-here',
  syncRunId: 'fresh-refresh-sync-run-id-here',
  refreshSnapshot: 'source',
  contractRegistry,
});
```

Use `refreshSnapshot: 'target'` for the inverse operation. Never edit poll status,
snapshot IDs, or Sync Log rows to simulate a refresh. After the operation, query
the current `source_polling_run_id` and `target_polling_run_id`, and verify the
unchanged side retained its prior ID:

```sql
SELECT source_polling_run_id, target_polling_run_id, status
FROM sync_bootstrap_runs
WHERE id = 'bootstrap-run-id-here';
```

Before final activation, use a transaction and verify every guard. The final
`SELECT` must show `SUCCESS` only for the exact poll versions entered by the
reviewer:

```sql
BEGIN IMMEDIATE;
UPDATE sync_bootstrap_runs
SET status = 'SUCCESS',
    activated_by = 'operator-name-here',
    activation_reason = 'approved bootstrap delta reason here',
    activated_source_polling_run_id = source_polling_run_id,
    activated_target_polling_run_id = target_polling_run_id,
    maximum_snapshot_age_ms = 86400000,
    activated_at = CURRENT_TIMESTAMP,
    completed_at = CURRENT_TIMESTAMP
WHERE id = 'bootstrap-run-id-here'
  AND status IN ('AWAITING_REVIEW', 'AWAITING_ACTIVATION')
  AND source_polling_run_id = 'source-polling-run-id-here'
  AND target_polling_run_id = 'target-polling-run-id-here'
  AND (
    SELECT COUNT(*)
    FROM polling_runs
    WHERE id IN (
      'source-polling-run-id-here',
      'target-polling-run-id-here'
    )
      AND status = 'SUCCESS'
      AND completed_at IS NOT NULL
  ) = 2
  AND NOT EXISTS (
    SELECT 1
    FROM sync_bootstrap_review_cases
    WHERE bootstrap_run_id = sync_bootstrap_runs.id
      AND required_for_activation = 1
      AND snapshot_status = 'CURRENT'
      AND (
        state <> 'RESOLVED'
        OR approval_valid <> 1
        OR approved_target_polling_run_id <>
          sync_bootstrap_runs.target_polling_run_id
        OR (
          outcome <> 'UNMANAGED'
          AND approved_source_polling_run_id <>
            sync_bootstrap_runs.source_polling_run_id
        )
      )
  )
  AND NOT EXISTS (
    SELECT 1
    FROM polling_runs
    WHERE id IN (
      'source-polling-run-id-here',
      'target-polling-run-id-here'
    )
      AND (
        status <> 'SUCCESS'
        OR completed_at IS NULL
        OR julianday('now') - julianday(completed_at) > 1.0
      )
  );
UPDATE sync_schedules
SET enabled = 1, updated_at = CURRENT_TIMESTAMP
WHERE process_name = (
    SELECT process_name
    FROM sync_bootstrap_runs
    WHERE id = 'bootstrap-run-id-here'
  )
  AND EXISTS (
    SELECT 1
    FROM sync_bootstrap_runs
    WHERE id = 'bootstrap-run-id-here'
      AND status = 'SUCCESS'
      AND schedule_was_enabled = 1
  );
SELECT status, activated_source_polling_run_id,
       activated_target_polling_run_id, activated_by, activated_at
FROM sync_bootstrap_runs
WHERE id = 'bootstrap-run-id-here';
-- COMMIT only when the final SELECT shows SUCCESS and exact IDs; otherwise ROLLBACK.
```

Inspect the latest complete snapshot:

```sql
SELECT sync_run_id, system_id, entity_id, COUNT(*) AS record_count
FROM sync_logs
JOIN polling_runs ON polling_runs.id = sync_logs.polling_run_id
WHERE polling_runs.status = 'SUCCESS'
GROUP BY sync_run_id, system_id, entity_id
ORDER BY sync_run_id DESC
LIMIT 20;
```

Never copy raw Employee rows into shared logs or tickets. Use IDs, counts, states,
and sanitized field names unless a restricted diagnostic artifact is explicitly
authorized.

## Planned Poll & Sync queries

Additional generic process definitions, routine target polling, source filters,
historical backfill, a management API, and management UI remain Planned. No
operator query in this section implies that those capabilities are Current.

Audit the Current process boundary with an executable label query:

```sql
SELECT process_name,
       CASE process_name
         WHEN 'hr-employees-learning' THEN 'Current'
         ELSE 'Planned extension'
       END AS capability_status
FROM sync_schedules
ORDER BY process_name;
```

Rows other than `hr-employees-learning` would be a future extension and are
Planned, not evidence that the generic capability is available.
