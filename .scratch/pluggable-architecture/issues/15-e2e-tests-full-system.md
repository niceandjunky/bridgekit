# 15: E2E Tests: Full System with Mocked External Systems

**What to build:**

Create end-to-end tests that start the full Bridgekit server, Bree workers, and mocked external systems. Verify the entire flow from polling through webhooks to adapter execution and shipping.

**Blocked by:** 14 (needs integration tests to verify basics)

**Status:** ready-for-agent

- [ ] Create `src/__tests__/pluggable-architecture.e2e.test.ts`
- [ ] Set up:
  - Fastify server instance (from #11 onwards)
  - Bree worker scheduler with polling + reconciliation workers
  - Mocked HR database (in-memory, populated with employees)
  - Mocked Learning API (HTTP stub, responds to create/update calls)
  - In-memory SQLite APP database
- [ ] Test scenario 1: Polling → Reconciliation → Adapter creation
  - Trigger polling worker → sync HR employees to APP sync_logs
  - Trigger reconciliation worker → create mappings
  - Send webhook to Fastify: `POST /webhooks/hr/employee.created` with new employee payload
  - Verify Learning API was called with correct payload
  - Verify mapping stored in APP
  - Verify Action logged to TAR + shipping worker processes it
- [ ] Test scenario 2: Adapter mutation flow
  - Use existing mapping from scenario 1
  - Send webhook to Fastify: `POST /webhooks/hr/employee.updated`
  - Verify Learning API was called to update
  - Verify Action logged to TAR
- [ ] Test scenario 3: Error handling (missing manager mapping)
  - Send webhook with employee whose manager isn't mapped
  - Verify adapter fails (error logged to Actions table)
  - Verify shipping worker doesn't retry FAILED action (or retries based on retry policy)
- [ ] All external calls mocked (MOCK_OUTBOUND=true)
- [ ] Run rarely (pre-release); slower than unit/integration tests but validates full integration
- [ ] Tests verify: startup, polling, reconciliation, adapter execution, shipping, error handling, cleanup
