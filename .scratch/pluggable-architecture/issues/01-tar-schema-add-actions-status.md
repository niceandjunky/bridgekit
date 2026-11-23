# 01: TAR Schema Enhancement: Add `actions.status` Column

**What to build:**

Extend the TAR (Trigger-Action-Result) schema to track action processing state. This enables detection of stuck records (workers that crash mid-processing) and manual intervention workflows. The schema change is backward-compatible; existing code continues to work.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] Add `status` column to `actions` table: `PENDING | SHIPPED | FAILED | PROCESSING`
- [ ] Create idempotent migration in `src/db/migrations/` (can be run on existing databases)
- [ ] Ensure column has sensible default (NULL or PENDING) so old actions don't break
- [ ] Verify schema is queryable and correct (integration test with real database operations)
- [ ] Update TypeScript types in `src/db/database.ts` to include status field
- [ ] No code logic changes in this ticket (just schema); shipping/retry logic happens in ticket #2
