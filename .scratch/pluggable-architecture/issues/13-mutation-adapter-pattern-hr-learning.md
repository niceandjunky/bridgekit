# 13: Mutation Adapter Pattern & HR→Learning Example

**What to build:**

Implement the mutation adapter pattern for updating existing entities: when an employee is updated in HR, update the corresponding record in Learning by looking up the existing mapping. Mutation adapters must find both primary and referenced entity mappings before proceeding.

**Blocked by:** 10, 11, 08 (needs AppClient, injection, reconciliation to have created mappings)

**Status:** ready-for-agent

- [ ] Create `src/systems/learning/adapters/mutation.ts` with `hrEmployeeUpdatedAdapter`
- [ ] Adapter workflow:
  1. Receives Trigger: `{ system: 'hr', event: 'employee.updated', payload: { id: 5, name: 'Jane Doe-Smith', manager_id: 7, ... } }`
  2. Query AppClient for employee's mapping: `appClient.getMapping('Employee', 5, 'learning')`
  3. If mapping missing → throw error (employee must exist in Learning first; fail fast)
  4. Query AppClient for manager's mapping: `appClient.getMapping('Employee', 7, 'learning')`
  5. If manager mapping missing → throw error (manager must be pre-mapped)
  6. Call Learning API to update employee (using Learning ID from mapping)
  7. Log Action + Result to TAR with status=SHIPPED and Learning ID
- [ ] No new mapping created (mapping already exists from creation adapter #12)
- [ ] Fail-fast semantics: if any mapping (primary or referenced) is missing, throw error immediately
- [ ] Error messages are clear: "Employee#5 not mapped to Learning; employee must be created first"
- [ ] Idempotency: Update-by-ID semantics (calling update twice with same data = idempotent in target system)
- [ ] Unit tests: mock AppClient, mock Learning API, verify correct calls and error handling
- [ ] Integration tests: seed APP mappings, send HR webhook, verify Learning update called, Action logged
- [ ] Example: `export const hrEmployeeUpdatedAdapter = { name: '...', handle: async (trigger, context) => { ... } }`
