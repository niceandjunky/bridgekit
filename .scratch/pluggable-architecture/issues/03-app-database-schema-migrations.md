# 03: APP Database Schema & Migrations: Pluggable Architecture Tables

**What to build:**

Create the core data model for the pluggable architecture: system registry, entity definitions, identity mappings, polling audit trail, and reconciliation audit trail. This is the operational foundation for multi-system support.

**Blocked by:** None (can start immediately in parallel with #1-2)

**Status:** ready-for-agent

- [ ] Create `systems` table: (id, name, type, enabled, created_at)
- [ ] Create `entities` table: (id, name, zod_schema JSON, created_at)
- [ ] Create `mappings` table: (id, entity_id, system_id, internal_id, external_id, identifier, state, created_at, updated_at) with UNIQUE constraint on (entity_id, system_id, internal_id, external_id)
- [ ] Create `sync_logs` table: (id, system_id, entity_id, external_id, identifier, payload JSON, sync_run_id, reconciliation_state, reconciled_at, created_at) with UNIQUE constraint on (system_id, entity_id, external_id, sync_run_id)
- [ ] Create `polling_runs` table: (id, system_id, entity_id, started_at, completed_at, record_count, error_message, status)
- [ ] Create `reconciliation_runs` table: (id, source_system_id, target_system_id, entity_id, started_at, completed_at, matched_count, unmapped_count, pending_manual_review_count, status, policy_satisfied, status_message)
- [ ] Add database indices: (system_id, entity_id, external_id) on mappings and sync_logs for fast lookups
- [ ] Add foreign key constraints where appropriate (system_id, entity_id references)
- [ ] Create idempotent migrations in `src/db/migrations/` (safe to run multiple times, skip if already exists)
- [ ] Update TypeScript types in `src/db/database.ts` for all new tables
- [ ] Integration tests verify schema structure, indices, and basic CRUD operations
