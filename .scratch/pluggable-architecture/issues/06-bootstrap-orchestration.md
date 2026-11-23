# 06: Bootstrap Orchestration: Startup Validation & Worker Init

**What to build:**

Create the startup orchestrator that validates registry, environment, and system connectivity, then initializes Bree workers for polling and reconciliation. This is the entry point for bringing up the multi-system architecture.

**Blocked by:** 03, 04, 05 (needs schema, registry, env validation)

**Status:** ready-for-agent

- [ ] Create `src/systems/bootstrap.ts` with `bootstrap()` async function
- [ ] Step 1: Validate registry (from #4) using `validateRegistry()` and `validatePolicies()`
- [ ] Step 2: Validate environment (from #5) using per-system validation; fail if any enabled system missing required vars
- [ ] Step 3: Initialize APP database connection; fail if APP unavailable (APP is mandatory)
- [ ] Step 4: Attempt initialization of all other enabled system connections; warn if connection fails but don't block startup
- [ ] Step 5: Log startup summary: enabled systems, sync policies, polling/reconciliation workers that will be registered
- [ ] Bootstrap returns a context object with: validated registry, validated env, APP DB connection, system connection map
- [ ] Fail fast with clear error messages at each step (e.g., "APP database unavailable", "HR_DB_CONNECTION invalid")
- [ ] Bootstrap can be called early in `src/server.ts` to orchestrate all validation before Fastify starts
- [ ] Unit tests mock registry, env, DB connections; verify validation and error handling
- [ ] Integration tests with real in-memory databases verify full bootstrap flow
