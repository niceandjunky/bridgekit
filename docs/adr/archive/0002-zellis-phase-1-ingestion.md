# ADR-0002: Zellis HR Webhook Ingestion & Phase 1 Scope

> **Audience:** Maintainers and historians investigating superseded Zellis Phase 1 decisions.

**Status:** Superseded and archived
**Date:** 2026-11-20  
**Authors:** @niceandjunky  
**Stakeholders:** Integration team, ops, Tier-2 AI agents

> **Archive notice:** This record is preserved as historical context. Its Core
> shipping, local fallback, route names, event inventory, configuration names,
> and Phase 1 scope are not Current behavior. Use
> [ADR-0002](../0002-sqlite-primary-logging-architecture.md) for APP
> persistence authority and
> [ADR-0006](../0006-async-trigger-processing-and-adapter-preparation.md)
> for the Current asynchronous lifecycle.

---

## Problem Statement

Bridgekit's first production integration is **Zellis HR → Cornerstone Learning**. Before designing adapters and transformation logic, we must prove that the core infrastructure can:

1. Receive webhooks reliably from Zellis (Azure Event Grid + CloudEvents v1.0).
2. Validate webhook authenticity (HMAC signature verification).
3. Buffer triggers locally when Core is unreachable.
4. Provide audit trails for debugging.

This ADR establishes **Phase 1 scope: webhook ingestion only.** No adapter transformations, no Cornerstone dispatch yet.

---

## Solution: Webhook Ingestion with Deduplication & Local Buffering

### 1. Event Source: Zellis Webhooks

**Zellis Configuration:**
- Webhooks are delivered via **Azure Event Grid** (Zellis's managed service).
- Each webhook adheres to **CloudEvents v1.0 specification**.
- Webhooks POST to canonical event-type URLs (Zellis configurable):
  - `POST /webhooks/hr-new-employee-joins`
  - `POST /webhooks/hr-employee-updated`
  - `POST /webhooks/hr-employee-post-changed`
  - `POST /webhooks/hr-employee-left`
  - `POST /webhooks/hr-rehired`

**Webhook Authentication:**
- Each webhook includes `X-Zip-Signature` header (HMAC-SHA256).
- Shared secret stored in environment variable: `ZELLIS_WEBHOOK_SECRET`.
- Verification: `HMAC-SHA256(payload, secret)` must match header signature.

**Webhook Payload Structure:**
- Root-level `id` field (UUID, globally unique per event).
- Adheres to CloudEvents v1.0 spec (standard envelope).
- Payload structure TBD (Phase 2); Phase 1 accepts and stores raw JSON.

---

### 2. Event Type Naming & Generic Domains

**Decision:** Use canonical **generic domain names** (not vendor-specific).

**Mapping (documented in GLOSSARY.md):**
- `hr` domain → Zellis (vendor)
- `learning` domain → Cornerstone On Demand (vendor, Phase 2)

**Five Zellis HR Event Types (generic names):**
1. `hr-new-employee-joins` ← Zellis webhook: new employee onboarding
2. `hr-employee-updated` ← Zellis webhook: employee record changed
3. `hr-employee-post-changed` ← Zellis webhook: position/role change
4. `hr-employee-left` ← Zellis webhook: employee termination
5. `hr-rehired` ← Zellis webhook: former employee re-hired

**Event Type Extraction:**
- Fastify route captures from URL path: `/webhooks/hr-new-employee-joins` → `eventType = "new-employee-joins"`, `sourceSystem = "hr"`.

---

### 3. Deduplication

**Deduplication Mechanism:**
- Zellis CloudEvents `id` is globally unique per event.
- Phase 1 caches seen `id`s in SQLite with 1-hour TTL.
- Duplicate webhook (same `id` within 1 hour) → return `202 Accepted` immediately without creating Trigger.

**Purpose:**
- Prevents double-processing if Zellis retries (network hiccup on response).
- Keeps audit trail clean from day one.
- Leverages CloudEvents v1.0 built-in uniqueness guarantee.

**Cache Table:**
```sql
CREATE TABLE dedup_cache (
  source_system TEXT NOT NULL,
  source_id TEXT NOT NULL,
  seen_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (source_system, source_id)
);
```

---

### 4. Trigger Instantiation & Buffering

**When a webhook passes validation:**

1. Extract `id` from CloudEvents payload → `source_id`.
2. Assign fresh `transactionId` (UUIDv4).
3. Create Trigger object: `{ transactionId, sourceSystem="hr", eventType, source_id, rawPayload }`.
4. Assign idempotency key: `${transactionId}#trigger`.
5. Attempt `core_log_trigger(transactionId, sourceSystem, eventType, rawPayload)` via MCP.
   - **Success (Core reachable):** Webhook returns `202 Accepted`. Trigger logged to Core.
   - **Failure (Core unreachable):** Write Trigger to local SQLite buffer. Webhook returns `202 Accepted` (graceful degradation).

**Triggers Table:**
```sql
CREATE TABLE triggers (
  id TEXT PRIMARY KEY,              -- transactionId (UUIDv4)
  source_system TEXT NOT NULL,      -- "hr", "learning", "recruitment", etc.
  event_type TEXT NOT NULL,         -- "new-employee-joins", etc.
  source_id TEXT NOT NULL,          -- Source system's unique event ID (CloudEvents id)
  raw_payload JSON NOT NULL,        -- Raw webhook body
  idempotency_key TEXT UNIQUE,      -- ${transactionId}#trigger
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  logged_to_core_at TIMESTAMP NULL, -- When flushed to Core (Phase 2)
  status TEXT DEFAULT 'pending',    -- pending | flushed | failed
  UNIQUE(source_system, source_id)  -- Composite safety check
);
```

**Metadata Captured (for auditing):**
- `id` (transactionId)
- `source_system`, `event_type`, `source_id`
- `raw_payload` (complete webhook body)
- `idempotency_key`
- `created_at` (timestamp of ingestion)
- `status` (pending/flushed/failed)

---

### 5. HTTP Response Codes

| Scenario | Status | Meaning |
|----------|--------|---------|
| Webhook valid; Core logged or buffered | **202 Accepted** | Async processing model; Zellis doesn't need to retry |
| HMAC verification failed | **400 Bad Request** | Zellis sent wrong signature; check shared secret and retry |
| Event type not in allowlist (not one of five) | **400 Bad Request** | Zellis misconfigured webhook URL; fix and retry |
| SQLite buffer write failed (disk full, corruption) | **500 Internal Server Error** | Infrastructure failure; Zellis should retry; ops alerted |

---

### 6. Logging & Observability

**Standard logging tier (all webhook arrivals + outcomes):**

- ✅ Webhook arrival: timestamp, eventType, source_id, transactionId
- ✅ HMAC verification: pass/fail + reason
- ✅ Deduplication: "seen before" (duplicate suppressed)
- ✅ Trigger creation: success + idempotency key
- ✅ Core logging attempt: success (Core) or fallback (SQLite buffer)
- ✅ Buffer threshold alerts: when buffer reaches 50, 100, 200 items
- ✅ Errors: HMAC failures, buffer write failures, Core unreachable

**Log Format:** Structured JSON with `transactionId` field for end-to-end tracing.

**Queryability:** "Get all events for transactionId `abc123`" → shows ingestion, buffering, flush status.

---

### 7. Error Handling

**HMAC Verification Failure:**
- Log the failure (which header was wrong, expected vs. actual).
- Return `400 Bad Request` to Zellis.
- Do not create a Trigger.
- Alert ops (suspicious activity or misconfigured secret).

**Invalid Event Type:**
- Log the unexpected eventType.
- Return `400 Bad Request`.
- Do not create a Trigger.
- Zellis should check its webhook URL configuration.

**Core Unreachable:**
- Log to stderr/file: "Core MCP unreachable, buffering to SQLite."
- Create Trigger + write to SQLite buffer.
- Return `202 Accepted` to Zellis (transparent).
- Background Bree worker will flush buffer when Core recovers (Phase 2).

**SQLite Write Failure:**
- Log critical error: "SQLite buffer write failed: [error]".
- Return `500 Internal Server Error` to Zellis.
- Alert ops immediately.
- Zellis will retry; this is a hard infrastructure failure.

---

### 8. Phase 1 Scope Boundaries

**Included (Phase 1):**
- ✅ Fastify webhook handlers for five event types.
- ✅ HMAC signature verification.
- ✅ CloudEvents deduplication.
- ✅ Trigger instantiation + logging.
- ✅ Core → SQLite fallback.
- ✅ Logging + alerts.
- ✅ SQLite schema migrations.
- ✅ Unit & integration tests for ingestion pipeline.

**Excluded (Phase 2+):**
- ❌ Adapter transformations (Trigger → Action).
- ❌ Cornerstone Learning API integration.
- ❌ Fallback buffer flush logic (background Bree worker).
- ❌ Deeper payload validation (Zod schemas per event type).
- ❌ Retry logic for failed deliveries.

**Success Criteria (Phase 1):**
- Zellis webhooks are received and deduplicated.
- Triggers are logged to Core when available.
- Triggers are buffered to SQLite when Core is unreachable.
- Ops can query the audit trail: "where did trigger X get to?"
- Fallback buffer does not lose data (all buffered triggers can be flushed later).

---

### 9. Configuration

**Environment Variables (Phase 1):**
```bash
ZELLIS_WEBHOOK_SECRET=<shared-secret-from-zellis>
MOCK_OUTBOUND=false                            # Phase 1 doesn't use this, Phase 2 will
LOG_LEVEL=info                                 # info | debug | error
```

**SQLite Database Location:**
```
.data/core-fallback.db
```

---

### 10. Future: Fallback Buffer Flush (Phase 2)

Phase 1 buffers Triggers to SQLite when Core is unreachable. **Phase 2** will add:

1. Bree background worker: "Every 5 minutes, is Core reachable?"
2. If Core reachable: drain buffer in FIFO order using idempotency keys.
3. Update `triggers.status` → `flushed` after successful MCP call.
4. If buffer >100 items and Core still unreachable after 10 minutes: emit critical alert.

This is not part of Phase 1; Phase 1 just buffers and waits.

---

## Consequences

### Positive
- ✅ Core infrastructure proven reliable under real webhook load.
- ✅ Audit trail from day one (all ingestion events in SQLite).
- ✅ Extensible schema (supports future Recruitment, CRM, Booking sources).
- ✅ Deduplication prevents double-processing from network retries.
- ✅ Graceful degradation when Core is unreachable.
- ✅ Clear scope boundary (ingestion-only) keeps Phase 1 focused.

### Negative / Tradeoffs
- ⚠️ SQLite fallback buffer requires monitoring (alerts when it grows).
- ⚠️ Phase 1 produces no visible Cornerstone output (ingestion-only).
- ⚠️ Full end-to-end proof-of-concept deferred to Phase 2.

---

## Related Documents

- **ADR-0001:** "Trigger-Action-Result Event Model & Adapter Registry Pattern" (foundation for this ADR).
- **GLOSSARY.md:** Defines generic domain names, Zellis vendor mapping, event types, and extensible schema design.
- [ADR-0002](../0002-sqlite-primary-logging-architecture.md): Current authoritative APP persistence decision.
- [ADR-0006](../0006-async-trigger-processing-and-adapter-preparation.md): Current asynchronous processing decision.
- [Technical architecture](../../technical/architecture.md): Current system topology and integration mechanics.

## Archived agent implementation notes

The Phase 1 agent guide has been consolidated into this archive and removed from active agent guidance. Its original task boundary was to exercise the public webhook seam, validate CloudEvents and HMAC, deduplicate source events, persist a Trigger, return `202` before adapter or destination work, and verify accepted, rejected, duplicate, and asynchronous outcomes. Those instructions are historical only; use the [runtime guide](../../technical/runtime.md), [webhook contract](../../technical/webhooks.md), and [agent documentation index](../../agents/README.md) for Current work.

---

## Approval & Sign-Off

- **Architect:** @niceandjunky (Accepted)
- **Date Accepted:** 2026-11-20

Co-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>
