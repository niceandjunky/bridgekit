# 14: Integration Tests: End-to-End Polling → Reconciliation → Adapter Flow

**What to build:**

Create comprehensive integration tests that verify the entire pluggable architecture flow: polling fetches data, reconciliation creates mappings, adapters query mappings and create/update records. Tests use in-memory SQLite and mocked external systems.

**Blocked by:** 12, 13 (needs creation + mutation adapters to test full flow)

**Status:** ready-for-agent

- [ ] Create `src/__tests__/pluggable-architecture.integration.test.ts`
- [ ] Set up in-memory SQLite APP database with all pluggable architecture tables (from #3)
- [ ] Seed sync_logs with HR + Learning employee records (simulating polling has run):
  - 5 HR employees (IDs 1-5): Jane, John, Alice, Bob, Charlie
  - 4 Learning users (IDs 101-104): Jane, John, Alice, Unknown (doesn't match any HR)
- [ ] Run reconciliation worker:
  - Verify 4 mappings created (Jane, John, Alice match)
  - Verify Charlie marked as orphaned_in_source (no Learning counterpart)
  - Verify Unknown marked as orphaned_in_target (no HR counterpart)
  - Verify policy validation: HR→Learning `fullCoverage=true` logs ERROR (Charlie missing)
- [ ] Simulate webhook: HR employee#5 (Charlie) created with manager#1 (Jane)
  - Run creation adapter → verify Learning API called to create Charlie
  - Verify mapping stored: HR#5 ↔ Learning#105
  - Verify Action logged to TAR with external_id=105
- [ ] Simulate webhook: HR employee#1 (Jane) updated (name changed)
  - Run mutation adapter → verify Learning API called to update Jane
  - Verify existing mapping reused: HR#1 ↔ Learning#101
  - Verify Action logged to TAR
- [ ] Edge case: webhook for HR employee#2 (John) with manager#999 (doesn't exist)
  - Run creation adapter → verify fails (manager not mapped)
  - Verify error logged clearly
- [ ] All tests run with MOCK_OUTBOUND=true (mocked Learning API calls)
- [ ] Tests verify query correctness, state machine transitions, error handling
