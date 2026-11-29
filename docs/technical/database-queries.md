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

## Poll & Sync queries

Poll & Sync is Planned. The following examples are a supported query shape for
maintenance and acceptance work once the corresponding migrations land; do not run
them against a Current database that lacks these tables.

Inspect schedule state:

```sql
SELECT process_name, enabled, next_due_at, active_run_id,
       lease_owner, lease_expires_at
FROM polling_schedules
ORDER BY next_due_at;
```

Inspect recent runs by phase:

```sql
SELECT id, process_name, occurrence_at, phase, status,
       started_at, completed_at
FROM sync_runs
ORDER BY occurrence_at DESC
LIMIT 20;
```

Inspect a bootstrap report:

```sql
SELECT reconciliation_state, COUNT(*) AS record_count
FROM sync_review_cases
WHERE sync_run_id = 'sync-run-id-here'
GROUP BY reconciliation_state
ORDER BY reconciliation_state;
```

Inspect unresolved manual review:

```sql
SELECT id, sync_run_id, entity_id, reason, created_at
FROM sync_review_cases
WHERE status = 'PENDING'
ORDER BY created_at;
```

Inspect the latest complete snapshot:

```sql
SELECT sync_run_id, system_id, entity_id, COUNT(*) AS record_count
FROM sync_logs
JOIN polling_runs ON polling_runs.id = sync_logs.polling_run_id
WHERE polling_runs.status = 'COMPLETE'
GROUP BY sync_run_id, system_id, entity_id
ORDER BY sync_run_id DESC
LIMIT 20;
```

Never copy raw Employee rows into shared logs or tickets. Use IDs, counts, states,
and sanitized field names unless a restricted diagnostic artifact is explicitly
authorized.
