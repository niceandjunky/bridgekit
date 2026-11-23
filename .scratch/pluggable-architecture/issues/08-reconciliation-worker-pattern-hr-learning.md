# 08: Reconciliation Worker Pattern & HR↔Learning Reconciliation

**What to build:**

Establish the reconciliation worker contract and implement the first example: HR↔Learning employee reconciliation. Reconciliation workers read unmapped sync_logs from two systems, attempt to match them by identity rules, and create mappings for high-confidence matches.

**Blocked by:** 03, 06, 07 (needs APP schema, bootstrap, sync_logs data from polling)

**Status:** ready-for-agent

- [ ] Define reconciliation worker interface: `async (context: { source, target, entity, appDb, logger }) → Promise<void>`
- [ ] Create reconciliation worker handler in `src/systems/app/processes.ts`
- [ ] Implement HR↔Learning employee reconciliation:
  - Query APP `sync_logs` for unmapped HR employees (reconciled_at IS NULL)
  - Query APP `sync_logs` for unmapped Learning employees (reconciled_at IS NULL)
  - For each HR employee, attempt to match against Learning employees using matching rules (from #9):
    - Full match: all fields in `fullMatch` rule exact match → create MAPPED mapping
    - Partial match: any field in `partialMatch` rule exact match → create PENDING_MANUAL_REVIEW mapping
    - No match: leave as UNMAPPED, categorize as `orphaned_in_source` (exists in HR, not in Learning)
  - For Learning employees with no match in HR, categorize as `orphaned_in_target`
  - Create mappings in APP `mappings` table for matched records
  - Update `sync_logs.reconciled_at` and `reconciliation_state` for processed records
  - Run completeness check: count matched/unmapped, validate against sync policy (from #4)
    - If `fullCoverage=true` but unmapped > 0 → log ERROR
    - If `fullCoverage=false` → log INFO (this is expected)
  - Log execution to APP `reconciliation_runs` table (matched_count, unmapped_count, policy_satisfied, status)
- [ ] Idempotency: use database transactions to prevent concurrent workers creating duplicate mappings
- [ ] Unit tests: mock sync_logs data, verify matching logic (exact/partial/no match scenarios)
- [ ] Integration tests: seed sync_logs with HR + Learning employees, run reconciliation, verify mappings created + policy validation
- [ ] Reconciliation worker can be registered with configurable interval (e.g., 1440 minutes = 24 hours)
