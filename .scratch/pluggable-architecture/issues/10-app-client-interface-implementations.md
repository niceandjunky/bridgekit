# 10: AppClient Interface & Implementations

**What to build:**

Create the AppClient interface that adapters use to query APP for identity mappings at runtime. Provide concrete and mock implementations so adapters can be tested in isolation.

**Blocked by:** 03 (needs mappings table)

**Status:** ready-for-agent

- [ ] Define `AppClient` interface in `src/webhooks/app-client.ts`:
  - `getMapping(entity_id: number, internal_id: string | number, target_system: string): Promise<string | number | null>`
  - `createMapping(entity_id: number, internal_id: string | number, target_system: string, external_id: string | number): Promise<void>`
- [ ] Implement concrete `AppDatabaseClient`:
  - `getMapping()` queries APP `mappings` table (entity_id, internal_id, target_system_id)
  - Returns external_id if found, null if not found (doesn't throw)
  - `createMapping()` inserts into APP `mappings` table (or updates if already exists); idempotent
  - If mapping already exists with same values, succeeds silently (no error)
  - Uses database transactions to prevent race conditions
- [ ] Implement mock `MockAppClient` for testing:
  - In-memory store: map of `(entity_id, internal_id, target_system) → external_id`
  - `getMapping()` returns from in-memory store
  - `createMapping()` stores in memory
  - Can be seeded with fixtures for test scenarios
- [ ] Error handling: `getMapping()` returns null for missing mappings (adapters decide how to handle)
- [ ] Export both implementations for use in webhook handler (#11) and adapter tests (#12-13)
- [ ] Unit tests: verify interface contract, mock implementation correctness
- [ ] Integration tests: verify concrete implementation queries APP database correctly
