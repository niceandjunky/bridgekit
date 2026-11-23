# 12: Creation Adapter Pattern & HR→Learning Example

**What to build:**

Implement the creation adapter pattern for new entities: when a new employee is created in HR, create the corresponding record in Learning and store the new mapping. Creation adapters query referenced entities (manager must be pre-mapped) and fail if mappings are missing.

**Blocked by:** 10, 11, 08 (needs AppClient, injection, reconciliation to have created mappings)

**Status:** ready-for-agent

- [ ] Create `src/systems/learning/adapters/creation.ts` with `hrEmployeeCreatedAdapter`
- [ ] Adapter workflow:
  1. Receives Trigger: `{ system: 'hr', event: 'employee.created', payload: { id: 5, name: 'Jane Doe', manager_id: 7, ... } }`
  2. Query AppClient for manager's mapping: `appClient.getMapping('Employee', 7, 'learning')`
  3. If manager mapping missing → throw error (manager must be pre-synced; fail fast)
  4. Call Learning API to create new employee (with manager's Learning ID in payload)
  5. Receive external_id from Learning API (e.g., 42)
  6. Call `appClient.createMapping('Employee', 5, 'learning', 42)` to store new mapping
  7. Log Action + Result to TAR with status=SHIPPED and external_id=42
- [ ] Fail-fast semantics: if any required mapping missing, throw error immediately
- [ ] Error messages are clear: "Employee#7 (manager) not mapped to Learning; reconciliation must run first"
- [ ] Idempotency: Trigger deduplication (#1) prevents same webhook twice; if accidental replay, Learning API rejects duplicate create by ID
- [ ] Unit tests: mock AppClient, mock Learning API, verify correct calls and error handling
- [ ] Integration tests: seed APP mappings, send HR webhook, verify Learning create called, mapping stored, Action logged
- [ ] Example: `export const hrEmployeeCreatedAdapter = { name: '...', handle: async (trigger, context) => { ... } }`
