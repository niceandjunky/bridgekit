# Zellis Phase 1: Webhook Ingestion Integration Guide

**Purpose:** Quick reference for Tier-2 AI agents scaffolding Phase 1 (webhook handler, SQLite migrations, unit tests).

**Related:**
- **[ADR-0002 (Archived)](../adr/archive/0002-zellis-phase-1-ingestion.md):** Phase 1 scope and rationale (historical)
- **[ADR-0002 (Current)](../adr/0002-sqlite-primary-logging-architecture.md):** Current Approach 2 (SQLite-primary) architecture
- **GLOSSARY.md:** Canonical domain names, event types, vendor mappings

---

## Phase 1 Scope

**Goal:** Prove Bridgekit can reliably **ingest** Zellis HR webhooks and **buffer** them locally when Core is unreachable.

**In Scope:**
- ✅ Fastify webhook handlers (five event types)
- ✅ HMAC signature verification (`X-Zip-Signature`)
- ✅ CloudEvents deduplication (1-hour cache)
- ✅ Trigger instantiation + logging to Core/SQLite
- ✅ SQLite schema + migrations
- ✅ Logging + observability (standard tier)
- ✅ Unit & integration tests

**Out of Scope (Phase 2+):**
- ❌ Adapter transformations
- ❌ Cornerstone Learning integration
- ❌ Fallback buffer flush logic
- ❌ Retry mechanisms

---

## Configuration

**Environment Variables:**
```bash
ZELLIS_WEBHOOK_SECRET=<shared-secret-from-zellis>
LOG_LEVEL=info
MOCK_OUTBOUND=false  # Not used in Phase 1
```

**SQLite Database:**
```
.data/core-fallback.db
```

---

## Fastify Handler Contract

### Routes

Five webhook routes, one per HR event type:

```
POST /webhooks/hr-new-employee-joins
POST /webhooks/hr-employee-updated
POST /webhooks/hr-employee-post-changed
POST /webhooks/hr-employee-left
POST /webhooks/hr-rehired
```

### Handler Flow

1. **Extract event type from path** → `eventType = path segment`
2. **Verify HMAC signature** → `X-Zip-Signature` header matches `HMAC-SHA256(payload, ZELLIS_WEBHOOK_SECRET)`
   - On failure: return `400 Bad Request`, log error, do not create Trigger
3. **Check allowlist** → eventType must be one of the five
   - On failure: return `400 Bad Request`, log error, do not create Trigger
4. **Extract CloudEvents id** → `source_id = body.id`
5. **Deduplication check** → query `dedup_cache` for `(source_system='hr', source_id)`
   - If found and `seen_at > now() - 1 hour`: return `202 Accepted`, log "duplicate", exit
   - If not found or expired: continue
6. **Assign transactionId** → `transactionId = UUIDv4()`
7. **Assign idempotency key** → `idempotencyKey = "${transactionId}#trigger"`
8. **Log to Core** → call `core_log_trigger(transactionId, 'hr', eventType, body)`
   - On success: continue to step 9
   - On failure (Core unreachable): go to step 10
9. **Return 202 Accepted**
10. **Fallback: buffer to SQLite** → insert into `triggers` table
11. **Insert into dedup_cache** → `(source_system='hr', source_id, seen_at=now())`
12. **Return 202 Accepted** (transparent to Zellis)

### Error Responses

```typescript
// HMAC verification failed
return reply.status(400).send({ error: "Unauthorized", reason: "Invalid signature" });

// Event type not in allowlist
return reply.status(400).send({ error: "Bad Request", reason: "Unknown event type" });

// SQLite buffer write failed
return reply.status(500).send({ error: "Internal Server Error", reason: "Database unavailable" });

// All success paths (Core or buffer)
return reply.status(202).send({ status: "accepted", transactionId });
```

---

## SQLite Schema

### Table: `triggers` (Fallback Buffer)

```sql
CREATE TABLE triggers (
  id TEXT PRIMARY KEY,              -- transactionId (UUIDv4)
  source_system TEXT NOT NULL,      -- "hr", "learning", "recruitment", etc.
  event_type TEXT NOT NULL,         -- "new-employee-joins", etc.
  source_id TEXT NOT NULL,          -- CloudEvents id from webhook
  raw_payload JSON NOT NULL,        -- Complete webhook body
  idempotency_key TEXT UNIQUE,      -- ${transactionId}#trigger
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  logged_to_core_at TIMESTAMP NULL, -- When flushed to Core (Phase 2)
  status TEXT DEFAULT 'pending',    -- pending | flushed | failed
  UNIQUE(source_system, source_id)  -- Composite safety
);

CREATE INDEX idx_triggers_source_created ON triggers(source_system, created_at);
CREATE INDEX idx_triggers_status ON triggers(status);
```

### Table: `dedup_cache` (1-Hour TTL)

```sql
CREATE TABLE dedup_cache (
  source_system TEXT NOT NULL,
  source_id TEXT NOT NULL,
  seen_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (source_system, source_id)
);

CREATE INDEX idx_dedup_cache_seen_at ON dedup_cache(seen_at);
```

### Maintenance

**Prune dedup_cache hourly** (or on webhook arrival):
```sql
DELETE FROM dedup_cache WHERE seen_at < datetime('now', '-1 hour');
```

---

## Logging

**Use structured JSON logs with these fields:**

```json
{
  "timestamp": "2026-11-20T16:30:00Z",
  "level": "info",
  "transactionId": "a1b2c3d4-e5f6-4g7h-8i9j",
  "sourceSystem": "hr",
  "eventType": "new-employee-joins",
  "sourceId": "<zellis-cloudevents-id>",
  "action": "webhook_received|hmac_verified|dedup_hit|trigger_created|core_logged|buffered",
  "status": "success|failed",
  "reason": "optional error detail",
  "bufferSize": "optional: total pending triggers"
}
```

**Log Points:**
- ✅ Webhook arrival: `action: "webhook_received"`
- ✅ HMAC verification: `action: "hmac_verified"`, `status: "success|failed"`
- ✅ Deduplication: `action: "dedup_hit"` (or skipped if not hit)
- ✅ Trigger creation: `action: "trigger_created"`
- ✅ Core logged: `action: "core_logged"`, `status: "success"`
- ✅ Buffered to SQLite: `action: "buffered"`, `status: "success"`
- ✅ Errors: include `reason` field
- ✅ Alerts: when `bufferSize >= 50` or SQLite write fails

---

## Unit Tests

**Test cases for Fastify handler:**

1. **Happy path: Core available**
   - POST webhook → HMAC valid, eventType allowed, Core logs successfully → returns 202
   - Trigger created with correct transactionId
   - `triggers` table is empty (not buffered)
   - `dedup_cache` has entry

2. **Happy path: Core unreachable**
   - POST webhook → HMAC valid, eventType allowed, Core MCP fails → returns 202
   - Trigger buffered to SQLite with `status = 'pending'`
   - `dedup_cache` has entry

3. **Duplicate webhook (within 1 hour)**
   - POST same webhook twice (same `source_id`) → second returns 202 immediately
   - Only one Trigger created (not duplicated)
   - Logs "dedup_hit"

4. **HMAC verification failure**
   - POST webhook with wrong `X-Zip-Signature` → returns 400
   - No Trigger created
   - No dedup_cache entry
   - Error logged

5. **Invalid event type**
   - POST to `/webhooks/hr-unknown-event` → returns 400
   - No Trigger created
   - Error logged

6. **SQLite write failure (catastrophic)**
   - Mock `triggers` table insert to fail → returns 500
   - Error logged
   - Ops alerted (via structured log)

7. **Dedup cache cleanup**
   - Insert old entries into `dedup_cache`
   - Run cleanup query (older than 1 hour)
   - Verify old entries deleted, new entries remain

---

## Integration Tests

**End-to-end tests (optional for Phase 1, consider for Phase 1b):**

1. **Webhook ingestion → Core logging → audit trail**
   - POST webhook
   - Verify entry in Core audit ledger (mocked or real)
   - Verify entry in SQLite `triggers` table
   - Query by transactionId → find complete record

2. **Webhook ingestion → Core unreachable → fallback buffer → manual flush (Phase 2)**
   - Mock Core MCP to be unreachable
   - POST multiple webhooks
   - Verify all buffered to SQLite with `status = 'pending'`
   - Unmock Core
   - Verify buffer can be queried for flush candidates

---

## Deployment Checklist

- [ ] Environment variables set: `ZELLIS_WEBHOOK_SECRET`, `LOG_LEVEL`
- [ ] SQLite schema migrated: `triggers` and `dedup_cache` tables created
- [ ] Fastify app started, routes registered: five webhook endpoints
- [ ] HMAC verification tested with Zellis-provided test payload
- [ ] Dedup cache pruning scheduled (hourly job or on-demand)
- [ ] Logging configured to structured JSON output
- [ ] Monitoring/alerts set: buffer size, Core unreachable, SQLite failures
- [ ] Zellis webhook URLs configured to point to `https://your-domain/webhooks/hr-*`
- [ ] Unit tests passing
- [ ] Ready for first webhook (can be sent by Zellis ops manually)

---

## Troubleshooting

**"HMAC verification failed"**
- Verify `ZELLIS_WEBHOOK_SECRET` matches Zellis's shared secret.
- Check that signature is extracted from `X-Zip-Signature` header correctly.
- Verify HMAC algorithm is SHA256 (not SHA1 or MD5).

**"Core unreachable, buffering to SQLite"**
- Expected if Core MCP is down.
- Check Core availability manually (ping MCP endpoint).
- Verify `.data/core-fallback.db` has write permissions.
- Monitor buffer size; flush logic is Phase 2.

**"Duplicate webhook detected"**
- Normal if Zellis retries delivery (network hiccup).
- Verify dedup cache TTL is appropriate (1 hour default).
- If duplicates appear >1 hour apart, dedup_cache was pruned; re-process is correct.

**"SQLite insert failed"**
- Disk full? Check `.data/` partition.
- File permissions? Verify process can write to `.data/core-fallback.db`.
- Schema mismatch? Verify migrations ran correctly.

---

## Future: Phase 2 Prep

When Phase 2 begins (Adapter transformations + Cornerstone dispatch):

1. **Review triggers table** → all Phase 1 triggers have `status = 'pending'` or `'flushed'`.
2. **Implement Adapter Registry** → `hr-*-to-learning` adapters.
3. **Implement Fallback Flush Worker** → Bree job to drain `triggers` with `status = 'pending'` to Core.
4. **Implement Dispatch Logic** → after Action generation, POST to Cornerstone endpoints.
5. **Add Retry Worker** → scan Core for failed Actions, replay as new Triggers.

---

**Last Updated:** 2026-11-20

Co-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>
