# 07: Polling Worker Pattern & HR Employee Polling

**What to build:**

Establish the polling worker contract and implement the first example: HR employee polling. Polling workers periodically fetch all records from an external system and write them to `sync_logs` for reconciliation to consume.

**Blocked by:** 03, 06 (needs APP schema, bootstrap to register worker)

**Status:** ready-for-agent

- [ ] Define polling worker interface: `async (context: { system, entity, appDb, externalDb, logger }) → Promise<void>`
- [ ] Create `src/systems/app/processes.ts` with `registerPollingProcess(name, interval, handler)` function that Bree can call
- [ ] Implement HR employee polling worker:
  - Connects to HR database (via context.externalDb)
  - Fetches all employees (or employees modified since last sync)
  - For each employee, extracts `identifier` fields per Employee Zod schema (firstName, lastName, email)
  - Writes to APP `sync_logs` table with unique `sync_run_id` for this polling run
  - Logs execution to APP `polling_runs` table (started_at, completed_at, record_count, status)
  - On error, logs status=FAILED with error_message
- [ ] Idempotency: `UNIQUE(system_id, entity_id, external_id, sync_run_id)` prevents duplicates if worker crashes mid-run and restarts
- [ ] If HR database unavailable, polling worker fails (logs error, Bree will retry)
- [ ] If APP database unavailable, polling worker fails (can't write sync_logs)
- [ ] Unit tests: mock HR database, verify correct SQL inserts to sync_logs
- [ ] Integration tests: seed HR with employee records, run polling worker, verify sync_logs populated correctly
- [ ] Polling worker can be registered with configurable interval (e.g., 360 minutes = 6 hours)
