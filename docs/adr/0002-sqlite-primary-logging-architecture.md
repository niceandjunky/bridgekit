# ADR-0002: Approach 2 — SQLite-Primary Logging Architecture

**Status:** Accepted  
**Date:** 2026-11-22  
**Authors:** @niceandjunky  
**Stakeholders:** Integration developers, operations, Tier-2 AI agents, Core MCP team

---

## Problem Statement

Bridgekit must reliably log every incoming webhook (Trigger) to an immutable audit ledger while maintaining high availability and responsive webhook handling. Two approaches are possible:

### Approach 1: Core-Primary Logging (Synchronous)
- Webhook handler calls `core_log_trigger()` to Core MCP synchronously
- Returns `202 Accepted` to sender only after Core logs the trigger
- **Problems:**
  - Webhook response time = network latency to Core
  - If Core is slow or unreachable, webhooks are blocked (no graceful degradation)
  - Core availability directly impacts Bridgekit availability
  - Scaling issue: Core becomes a bottleneck as webhook volume increases

### Approach 2: SQLite-Primary Logging (Asynchronous)
- Webhook handler logs Trigger to local SQLite **immediately** (synchronous)
- Returns `202 Accepted` to sender without waiting for Core
- Background shipping worker asynchronously ships unshipped Triggers to Core
- **Question:** Is the async delay and eventual-consistency model acceptable?

---

## Solution: Adopt Approach 2 (SQLite-Primary)

### Architecture (Two-Phase Logging)

**Phase 1 (Synchronous, Fast):**
1. Webhook arrives at Fastify handler
2. Handler creates Trigger object (transactionId, sourceSystem, eventType, rawPayload)
3. Handler writes Trigger to SQLite immediately (`.data/core-fallback.db`)
4. Handler returns `202 Accepted` to sender (no blocking)

**Phase 2 (Asynchronous, Background):**
1. Shipping worker polls every N seconds (default: 60s, configured via `SHIPPING_INTERVAL_MS`)
2. Worker queries: `SELECT * FROM triggers WHERE shipped_to_core_at IS NULL LIMIT 100`
3. For each unshipped Trigger, worker calls `core_log_trigger()` to Core via MCP RPC
4. On success, worker updates: `shipped_to_core_at = CURRENT_TIMESTAMP`
5. On failure (Core unreachable), Trigger remains in `pending` state; will retry on next cycle

### Why Approach 2 is Better

1. **Fast Response:** Webhook handler returns immediately (no network latency to Core)
   - Local SQLite write is O(1) relative to webhook processing
   - Sender gets acknowledgment in <10ms vs. 100ms+ for Core RPC

2. **Core Resilience:** If Core is unreachable:
   - Bridgekit continues accepting webhooks (no service interruption)
   - Triggers buffer locally with strict FIFO ordering
   - Automatic flush when Core recovers (idempotent via transactionId)
   - No data loss (SQLite WAL mode guarantees durability)

3. **Decoupled from Core Availability:**
   - Core outages don't cascade to Bridgekit availability
   - Bridgekit can serve webhooks even if Core is down for hours
   - Core performance (slow RPC) doesn't affect webhook latency

4. **Operational Simplicity:**
   - Single persistent datastore (SQLite) is easier to manage than remote Core dependency
   - Disaster recovery is straightforward (backup SQLite file)
   - Local queryability: ops can inspect trigger backlog without Core access

5. **Scalability:**
   - Core is decoupled from webhook ingestion path
   - Shipping worker batches RPCs (100 Triggers per cycle), not 1 RPC per webhook
   - Shipping can be tuned independently (faster/slower intervals, batch sizes)

### APP System: Same SQLite-Primary Approach

ADR-0005 (Pluggable Multi-System Architecture) extends Bridgekit to support multiple system pairs (HR↔Learning, HR↔CRM, etc.) with a central APP system that:
- Maintains identity mappings (HR#5 ↔ Learning#42) in `mappings` table
- Logs polling audit trail in `sync_logs` and `polling_runs` tables
- Logs reconciliation audit trail in `reconciliation_runs` table

The APP system follows the **same SQLite-primary pattern** established in this ADR:
- **Phase 1 (Synchronous):** Polling and Reconciliation Workers write directly to SQLite (no blocking on Core)
- **Phase 2 (Asynchronous):** Shipping worker asynchronously ships audit records to Core MCP
- **Fallback Buffer:** If Core is unreachable, APP audit trail buffers locally; flushes on recovery

**Result:** Bridgekit's availability is decoupled from Core, Webhook system, Polling/Reconciliation system, and APP system all use the same resilience pattern.

---

## Tradeoffs & Consequences

### Positive

- ✅ **High Availability:** Bridgekit survives Core outages; webhooks continue flowing
- ✅ **Fast Webhook Response:** <10ms local write vs. 100ms+ remote RPC
- ✅ **Resilient to Network Issues:** Transient Core connectivity loss doesn't block webhooks
- ✅ **Idempotent Recovery:** Idempotency keys prevent duplicate shipping on retry
- ✅ **Operational Visibility:** Local SQLite queries show exact trigger backlog status
- ✅ **Disaster Recovery:** Simple backup/restore procedure (copy SQLite file)
- ✅ **Independent Tuning:** Shipping interval and batch size independent of webhook ingestion

### Negative / Considerations

- ⚠️ **Eventual Consistency:** Triggers are not immediately in Core; delivery is async (default 60s delay)
  - **Implication:** Clients cannot query Core immediately after webhook arrival (must wait for shipping)
  - **Mitigation:** Document this SLA; query SQLite directly if immediate visibility needed

- ⚠️ **Backlog Risk:** If Core is unreachable indefinitely, unshipped Triggers accumulate
  - **Implication:** Disk space requirements grow; must monitor backlog
  - **Mitigation:** Set up alerts (>1000 unshipped triggers), implement retention policies, increase disk capacity

- ⚠️ **Operational Complexity:** Requires monitoring two systems (SQLite + Core shipping)
  - **Implication:** New observability requirements (backlog queries, shipping worker health)
  - **Mitigation:** Document monitoring queries; integrate with alerting (DataDog, Prometheus, etc.)

- ⚠️ **SQLite Scalability Limits:** SQLite is single-writer; not suitable for extreme throughput
  - **Implication:** Triggers table must not grow unbounded
  - **Mitigation:** Implement retention (delete old triggers after N days); WAL mode for concurrency

---

## Alternatives Considered

### Alternative 1: Core-Primary (Synchronous) — REJECTED
- Pro: Immediate visibility in Core; no backlog risk
- Con: Webhook latency = Core RPC latency; blocked on Core availability; scaling bottleneck
- **Verdict:** Too slow, not resilient enough. Bridgekit availability tied to Core.

### Alternative 2: Hybrid (Fallback Only, No Async Shipping) — REJECTED
- Idea: Try Core first; if Core fails, fall back to SQLite (but don't ship asynchronously)
- Pro: Simpler code (no shipping worker)
- Con: Triggers stuck in SQLite forever if Core remains unreachable; no automatic recovery
- **Verdict:** Lacks recovery story. Triggers lost on extended Core outage.

### Alternative 3: Approach 2 with Faster Shipping — CONSIDERED
- Increase `SHIPPING_INTERVAL_MS` to 10s instead of 60s (more aggressive shipping)
- Pro: Faster propagation to Core
- Con: More frequent shipping worker invocations; higher Core load; higher latency variance
- **Verdict:** Acceptable; tunable based on SLA (60s default, ops can adjust)

---

## Operational Implications

### Monitoring Required

Ops must monitor:
1. **Shipping Backlog:** `SELECT COUNT(*) FROM triggers WHERE shipped_to_core_at IS NULL`
   - Alert if >1000 for >5 minutes (backlog building, Core unreachable)
2. **Shipping Worker Health:** Logs for worker crashes, Core connection errors
3. **SQLite Disk Usage:** Triggers table growth; ensure disk capacity
4. **Retention Cleanup:** Verify old triggers are being deleted per `RETENTION_DAYS_*` policy

### Configuration

- `SHIPPING_URL`: Core MCP endpoint (required for shipping)
- `SHIPPING_INTERVAL_MS`: How often worker polls (default 60s, range 10s–300s)
- `RETENTION_DAYS_SHIPPED`: Delete shipped Triggers after N days (default 7)
- `RETENTION_DAYS_UNSHIPPED`: Delete unshipped Triggers after N days (default 30)

### Disaster Recovery

- **Backup:** `cp .data/core-fallback.db .data/core-fallback.db.backup`
- **Restore:** Stop app, replace SQLite file, restart app
- **Recovery:** Shipping worker resumes idempotently (safe, no duplicate shipping)

---

## Related Documents

- **[docs/technical/architecture.md](../technical/architecture.md):** System architecture overview, two-phase logging model
- **[GLOSSARY.md](../../GLOSSARY.md):** Trigger, Action, Result, Adapter, Registry definitions
- **[README.md](../../README.md):** Operational guide with monitoring queries and troubleshooting
- **[Archive: ADR-0002 (Zellis Phase 1)](./archive/0002-zellis-phase-1-ingestion.md):** Historical context (Phase 1 scope)
- **[ADR-0001](./0001-trigger-action-result-event-model.md):** TAR model and Adapter Registry

---

## Implementation Status

- ✅ **Core Implementation:** Shipping worker (src/workers/shipping-worker.ts) complete
- ✅ **Configuration:** Environment variables documented (.env.example)
- ✅ **Monitoring:** Query patterns documented in README.md
- ✅ **Testing:** Integration tests cover ingestion → shipping → Core flow
- ⚠️ **Alerting:** Backlog and worker-health alerts recommended (not yet implemented)

---

## Approval & Sign-Off

- **Architect:** @niceandjunky (Accepted)
- **Date Accepted:** 2026-11-22

Co-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>
