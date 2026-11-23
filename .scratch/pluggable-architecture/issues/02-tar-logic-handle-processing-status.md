# 02: TAR Logic Enhancement: Handle PROCESSING Status

**What to build:**

Update shipping and retry logic to recognize and safely handle the new `PROCESSING` status. This prevents retrying stuck records (where a worker crashed mid-operation) and enables manual investigation/override workflows.

**Blocked by:** 01 (needs `actions.status` column to exist)

**Status:** ready-for-agent

- [ ] Update shipping worker to skip records with `status = PROCESSING` (don't retry stuck records)
- [ ] Update retry worker to only retry `status = PENDING` or `status = FAILED` records
- [ ] Implement stuck-record detection: query for `status = PROCESSING AND updated_at > STUCK_THRESHOLD_SECONDS` (threshold configurable via env, default 300 sec)
- [ ] Log stuck records as warnings with context (action ID, last update time, system, payload summary)
- [ ] Add manual override endpoint: `PUT /actions/{id}/status` with body `{ status: "SHIPPED" | "FAILED" }` for admin intervention
- [ ] Endpoint requires authentication (simple Bearer token check for MVP, using env var)
- [ ] Verify shipping worker correctly handles all four statuses in tests
- [ ] Verify stuck-record detection correctly identifies stranded records
- [ ] Verify manual override endpoint updates status and allows retry workflow to proceed
