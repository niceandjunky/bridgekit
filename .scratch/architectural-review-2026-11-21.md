# Bridgekit Architectural Review — 2026-11-21

**Reviewer:** Copilot  
**Review Date:** 2026-11-21  
**Scope:** Full codebase review against ADRs (ADR-0001, ADR-0002, ADR-0003) and GLOSSARY.md  
**Status:** Complete — 7 findings identified, ready for grilling and implementation

---

## Executive Summary

The codebase has solid infrastructure (Fastify, Zod, SQLite fallback, TAR logging). However, **one critical correctness bug** and **systematic vendor coupling** require immediate attention before Phase 2 work (adapters, vendor swaps). Once those are resolved, **three medium-priority refactorings** will improve testability and future maintainability.

**Timeline recommendation:** Fix the High-severity bug + vendor naming first (blockers), then tackle the medium-severity decompositions (better separation of concerns for future work).

---

## Findings by Severity

### 🔴 HIGH SEVERITY

#### 1. Deduplication Can Suppress Events That Were Never Durably Logged

**Files:** `src/webhooks/handler.ts` (lines 119–125, 148–155)  
**Problem:**

The deduplication key is **cached before the Trigger is logged to Core MCP**. If Core logging fails:
1. Handler returns `202 Accepted` to Zellis (acknowledging receipt).
2. The dedup cache entry is already in place.
3. When Zellis retries the same webhook, it's treated as a duplicate.
4. Event is silently lost — not logged to Core, not in fallback buffer.

**Code flow today:**
```
Step 1: Compute dedup key
const dedup_key = this.deduplication.getOrCreate(event.id);  
this.deduplication.cache.add(dedup_key);

Step 2: Try to log to Core
If this fails, dedup cache is already populated
const trigger_id = await this.mcp_client.log_trigger(...);  

Step 3: Return 202
response.status(202).send({ ... });
```

**Why it matters:**
- Violates the **TAR (Trigger-Action-Result) guarantee**: every event must have an audit trail.
- Silent data loss is worse than loud failure (harder to detect, impossible to replay).
- Breaks the fallback buffer contract (buffer should catch failed Core calls, but dedup cache prevents retries from reaching it).

**Impact:** Critical for correctness. Must fix before Phase 2.

**Recommendation strength:** Strong (fix immediately)

---

### 🟡 MEDIUM SEVERITY

#### 2. Vendor-Specific Naming Throughout Webhook Boundary

**Files:**
- `src/webhooks/handler.ts` (class `ZellisWebhookHandler`, config `zellisSecurity`)
- `src/webhooks/schemas.ts` (`ZellisEventTypeSchema`, `ZellisEventType`)
- `src/env.ts` (env var `ZELLIS_WEBHOOK_SECRET`, config property `zellisWebhookSecret`)
- `src/index.ts` (export `ZellisWebhookHandler`)
- Plus ~155 test references across 12 files

**Problem:**

Your ADR and GLOSSARY establish a **canonical naming rule**: use generic domain names (`hr`, `recruitment`, `crm`, `learning`) not vendor names (`Zellis`, `Cornerstone`). This signals:
- Future vendor swaps are possible without rewriting the application.
- The webhook boundary is decoupled from Zellis specifics.

Currently, the entire webhook layer is named after Zellis. This:
- Couples the codebase to a vendor (vendor lock-in signal).
- Makes future swaps (e.g., "we're moving HR to SAP SuccessFactors") require mass refactoring.
- Breaks the GLOSSARY contract for new contributors and AI agents.

**Scope:** Class rename, schema rename, env var rename, update all test fixtures.

**Why it matters:**
- **Blocks Phase 2**: Phase 2 adds adapters for other systems. Generic naming keeps the design clean.
- **ADR alignment**: ADR-0002 explicitly requires generic naming.
- **AI navigability**: Agents recognize generic names instantly.

**Recommendation strength:** Strong (fix immediately, blocks Phase 2)

---

#### 3. Webhook Handler Owns Too Many Responsibilities

**Files:** `src/webhooks/handler.ts` (class `ZellisWebhookHandler`, lines 28–156)

**Problem:**

One class does all of:
1. Route registration (Fastify route handlers for 5 event type endpoints).
2. Input validation (CloudEvent schema, event type parsing).
3. Deduplication (checks cache, computes keys).
4. TAR logging (calls Core MCP to log Trigger).
5. Fallback logic (catches Core errors, decides whether to buffer locally).
6. Dependency construction (creates `MCPCoreClient` internally).

This creates a **shallow, wide interface**: Constructor has 7 parameters, 10+ internal decision points. Hard to test a single concern in isolation.

**Proposed split:**
- **WebhookRouter**: Registers Fastify routes, delegates to handler.
- **EventValidator**: Parses CloudEvent, validates event type.
- **DeduplicationHandler**: Checks cache, computes keys, queries database.
- **TARLogger**: Calls Core MCP, catches errors, decides fallback.

Result: Each class has 1–2 responsibilities, testable in isolation.

**Recommendation strength:** Worth exploring (improves future velocity, not urgent)

---

#### 4. Vendor-Specific Target Action in Webhook Flow

**Files:** `src/webhooks/handler.ts` (lines 127–133)

**Problem:**

Webhook handler logs a `buffer_to_cornerstone` action when logging the Trigger to Core. But Phase 1 is ingestion-only. No adapters exist yet. No dispatch to Cornerstone happens.

**Why it matters:**
- **Confusion of concerns**: Phase 1 = receive + store. Phase 2 = transform + dispatch.
- **TAR model is weakened**: The Trigger should log *what arrived*, not *what will happen later*.

**Fix:** Remove `targetActions` from Trigger logging.

**Recommendation strength:** Worth exploring (correctness, clarifies the model)

---

#### 5. Webhook Event Type Not Validated Against CloudEvent Payload

**Files:** `src/webhooks/handler.ts` (lines 85–98, 110–116)

**Problem:**

Handler validates the route's event type but doesn't compare it with the payload's `type` field. If a webhook goes to the wrong route, it gets recorded under the wrong event type.

**Fix:** Assert `event.type` matches the route's expected event type (after normalizing vendor prefixes).

**Recommendation strength:** Worth exploring (improves data integrity)

---

#### 6. SQLite Implementation Leaks Across Module Boundaries

**Files:**
- `src/db/database.ts` (line 13: imports `better-sqlite3`)
- `src/webhooks/mcp-client.ts` (lines 11, 38–39: imports driver, performs raw SQL)

**Problem:**

Your architecture states: SQLite access allowed ONLY in `mcp-client.ts` (fallback buffer) and `deduplication.ts` (idempotency). Currently, both modules touch the driver; boundary is unclear.

**Fix:** Consolidate SQLite access into designated modules only.

**Recommendation strength:** Worth exploring (tightens architecture)

---

### 🟢 LOW SEVERITY

#### 7. Template Adapter Mixes Scaffold Guidance with Production Behavior

**Files:** `src/adapters/template.adapter.ts` (lines 20–24, 59–118)

**Problem:**

Template contains concrete transformation logic alongside example-only commentary. Tests are commented out and don't execute.

**Fix:** Clearly mark boilerplate vs. example contracts. Provide executable placeholder tests.

**Recommendation strength:** Speculative (low impact)

---

## Recommended Work Order

### Phase: Correctness & ADR Alignment (must do before Phase 2)

1. **Fix deduplication bug** (2 hours)
   - Highest risk of data loss. Clear fix.

2. **Refactor vendor naming** (3–4 hours)
   - Blocks Phase 2. Systematic refactor across 155 lines.

3. **Fix Phase 1 action logging** (1 hour)
   - Remove `targetActions` from Trigger logging.

4. **Add event type validation** (1 hour)
   - Assert route event type matches payload type.

### Phase: Testability & Maintainability (after blockers)

5. **Decompose webhook handler** (4–6 hours)
6. **Consolidate SQLite boundary** (2 hours)
7. **Clarify template adapter** (1 hour)

---

## Handoff Details for Next Session

- **Session DB:** All findings in `todos` table with blocking edges. Query: `SELECT * FROM todos WHERE status = 'pending' ORDER BY id`
- **Blocking:** `fix-dedup-bug` blocks 4 items. Once done, others can proceed in parallel.
- **Testing:** Use `MOCK_OUTBOUND=true npx vitest run <file>` to validate changes.
- **ADR references:** ADR-0001, ADR-0002, ADR-0003
- **GLOSSARY references:** Use generic terms (source system, target system, event type), not vendor names.

---

**Review Complete.** Next step: Grill through top candidates with `/grilling` to finalize design before implementation.

