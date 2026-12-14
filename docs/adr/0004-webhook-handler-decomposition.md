# ADR-0004: Webhook Handler Decomposition

> **Audience:** Maintainers and contributors changing webhook ingestion boundaries.

**Date:** 2026-11-22  
**Status:** Accepted  
**Decision Makers:** @niceandjunky, Copilot  
**Related:** ADR-0001 (Trigger-Action-Result Event Model), ADR-0002 (SQLite Primary Logging), ADR-0005 (Pluggable Multi-System Architecture)

---

## Context

The original `WebhookHandler` class was a monolith responsible for:
1. HMAC signature validation
2. CloudEvents format validation
3. Event type format validation
4. Deduplication checking
5. Trigger logging to SQLite
6. Fastify route registration and HTTP request/reply handling
7. Exception handling and status code mapping

This created tight coupling between:
- **Presentation layer** (Fastify request/reply) and **business logic** (validation, deduplication, logging)
- **HTTP concerns** (status codes, headers) and **domain logic** (Triggers, Adapters)
- **Synchronous webhook ingestion** and **asynchronous adapter dispatch**

As a result:
- Tests required a full Fastify instance even for unit-testing business logic
- Validation logic was hard to reuse outside the HTTP context
- Error handling mixed HTTP concerns with domain exceptions
- The scope was too broad; it was unclear who owned what

Additionally, the original design had a gap: **when do Adapters get invoked?** The handler validated and logged the Trigger synchronously, but had no mechanism to then look up and call Adapters without blocking the HTTP response.

---

## Decision

We decompose the monolith into focused HTTP, persistence, processing, and health components:

### 1. **RequestOrchestrator** (HTTP Adapter)
- **Owns:** framework-neutral request extraction and exception-to-HTTP translation
- **Does:** Receives an Engine runtime request, extracts parameters, calls WebhookHandler, catches exceptions, and returns an HTTP response value
- **Benefit:** WebhookHandler and orchestration are testable without Fastify

### 2. **WebhookHandler** (Business Logic Orchestrator)
- **Owns:** Webhook ingestion orchestration (synchronous only)
- **Does:** Validates with PayloadValidator, verifies HMAC, and crosses one WebhookAcceptor interface; returns `ACCEPTED` with a Trigger ID or `DUPLICATE`
- **Benefit:** Clear, testable business flow; no Fastify dependency; no knowledge of Adapters or persistence transaction boundaries

### 3. **Engine TAR** (Persistence Layer)
- **Owns:** the application-facing TAR persistence contract
- **Does:** owns the transaction boundaries for Trigger acceptance and the later Action/Result lifecycle
- **Benefit:** Logging logic is reusable; testable in isolation; easy to swap storage backend later

### 4. **WebhookAcceptor** (Webhook Acceptance Adapter)
- **Owns:** The one-call webhook acceptance boundary
- **Does:** Creates the Trigger ID, delegates one acceptance operation to Engine TAR, and returns the domain outcome
- **Benefit:** Webhook ingestion receives one domain-shaped `ACCEPTED` or `DUPLICATE` outcome while dialect-specific transaction rules stay in persistence

### 5. **PayloadValidator** (Business Logic: Validation)
- **Owns:** CloudEvents and event type validation
- **Does:** Zod schema validation; returns a `CloudEvent` or throws `ValidationError`
- **Benefit:** Validation reusable in Adapters or other contexts; pure function

### 6. **TriggerProcessor** (Async Worker: Adapter Dispatch)
- **Owns:** Asynchronous trigger-to-adapter handoff (runs in Bree worker)
- **Does:** Polls SQLite for `status='pending'` TAR Triggers, looks up Adapters from the Registry, atomically logs the complete Action set, and updates Trigger status to `'processed'`. This queue poll is distinct from the Engine-owned Sync lifecycle governed by ADR-0012.
- **Benefit:** Keeps HTTP handler fast (202 returns immediately); isolates expensive operations; independent of Fastify

### 7. **AdapterRegistry** (Module Singleton)
- **Owns:** Central discovery of Adapters by routing key
- **Does:** `findAdapters` reads Current entries declared in the module; `registerAdapter` supports explicit runtime additions
- **Benefit:** Adapters are decoupled from HTTP; routing is deterministic and inspectable

### 8. **HealthCheck** (Operational)
- **Owns:** Health reporting for observability
- **Does:** checks APP Database availability and returns `{ status, details, timestamp }`
- **Benefit:** Extendible without changing HTTP layer; independent of webhook flow

---

## Data Flow

### Synchronous (HTTP Handler)
```
Webhook Arrival
     ↓
FastifyBreeRuntimeHost (framework translation)
     ↓
RequestOrchestrator (HTTP adaptation)
     ↓
WebhookHandler.handleWebhook()
     ├─ PayloadValidator.validate() → ✓ valid
     ├─ WebhookAcceptor.accept()
     │    └─ Engine TAR → atomic dedup claim + pending Trigger INSERT
     └─ Return ACCEPTED { triggerId } or DUPLICATE
     ↓
RequestOrchestrator → HTTP 202 Accepted
     ↓
Webhook caller returns immediately (not blocked)
```

### Asynchronous (Bree Worker)
```
Bree Trigger Processing wake-up
     ↓
TriggerProcessor.processPending()
     ├─ Query: SELECT * FROM triggers WHERE status='pending'
     ├─ For each trigger:
     │  ├─ UPDATE status='processing'
     │  ├─ findAdapters(system, event)
     │  ├─ Prepare and transform every Adapter
     │  ├─ Atomically persist the complete Action set
     │  └─ UPDATE status='processed'
     └─ Sleep until next poll

Bree Action Delivery wake-up
     ↓
ActionDelivery.processPending()
     ├─ Claim one durable PENDING Action
     ├─ Deliver or resume mapping persistence
     ├─ Record append-only attempt history and current Result
     └─ Update only that Action
```

**Status Field Clarification:**
- **Triggers:** Use `status ∈ { pending, processing, processed, failed }`.
- **Actions:** Use `status ∈ { PENDING, PROCESSING, SUCCESS, FAILED }`; Result status owns the latest delivery outcome.
  - `PENDING`: Action logged, not yet dispatched
  - `FAILED`: Delivery failed (terminal state, stop retrying)
  - `PROCESSING`: Action claimed by the delivery worker; stale claims are reclaimed or classified as retryable/terminal using the delivery policy

---

## Responsibilities by Phase

| Phase | Owner | Responsibility |
|-------|-------|---|
| **Trigger Logging** | WebhookHandler + WebhookAcceptor + Engine TAR | Validate and atomically accept or deduplicate before returning 202 |
| **Adapter Lookup** | TriggerProcessor + AdapterRegistry | Claim pending Triggers, discover matching Adapters, prepare and transform each |
| **Action Logging** | TriggerProcessor + Engine TAR | Atomically persist the complete Action set |
| **Action Delivery** | ActionDelivery + Engine TAR | Deliver one Action, record attempts/Result, and persist mapping intent |
| **HTTP Adaptation** | RequestOrchestrator + Engine runtime host | Translate framework request → business logic → HTTP response |
| **Health Reporting** | HealthCheck | Monitor system health signals independently |

---

## Why This Decomposition

### Hard to Reverse? **YES**
- Once we separate HTTP adapter from business logic, we can't easily merge them back without losing testability and reusability.
- The separation forces a clear contract between layers.

### Surprising Without Context? **YES**
- Future contributors will wonder why WebhookHandler doesn't dispatch to Adapters, or why there's both a RequestOrchestrator and a WebhookHandler.
- This ADR explains the why.

### Trade-off? **YES**
- **Trade:** Synchronous ingestion (202 immediately) vs. fire-and-forget or waiting for Adapters
- **Winner:** Synchronous ingestion with async dispatch. Webhook callers don't wait for our downstream work.
- **Alternative considered:** Log Trigger and Actions synchronously within the HTTP handler, then dispatch in background. **Rejected:** couples Adapters to HTTP flow; makes HTTP slow if Adapters are slow.

---

## Consequences

### Positive
1. **Testability:** Each class tested in isolation without full Fastify instance
2. **Reusability:** PayloadValidator and WebhookAcceptor are independently substitutable at the webhook boundary
3. **Clarity:** Clear ownership; each class has one reason to change
4. **Performance:** Webhook handler returns 202 immediately; expensive work deferred to Bree
5. **Fault isolation:** Adapter failure (in Bree worker) doesn't crash HTTP server
6. **Extensibility:** Adding a Current flow updates the registry and does not touch the HTTP handler

### Negative (Mitigated)
1. **More files:** 8 classes instead of 1 monolith. **Mitigation:** Each class is simpler, smaller, more understandable.
2. **Async coordination:** Trigger state transitions happen across two processes (HTTP handler + Bree). **Mitigation:** SQLite status field is the source of truth; updates are atomic.
3. **Operational visibility:** Need to monitor Bree worker independently. **Mitigation:** HealthCheck class and observability hooks.

---

## Implementation Plan

**Phase 1: Extract classes (preserve current behavior)**
- Extract PayloadValidator, WebhookAcceptor, Engine TAR, and RequestOrchestrator into focused modules
- Refactor WebhookHandler to use injected dependencies
- Update tests to cover new classes independently
- Merge to `main`; no functional changes

**Phase 2: Implement TriggerProcessor (async adapter dispatch)**
- Create TriggerProcessor that polls and dispatches
- Implement AdapterRegistry with explicit Current entries and `findAdapters`
- Create HealthCheck class
- Refactor Bree worker configuration to load Adapters + Registry
- Merge to `main`; Bree now processes Triggers asynchronously

**Phase 3: Documentation**
- Maintain `docs/technical/architecture.md` (system overview and data flow)
- Maintain `docs/technical/webhooks.md` (current webhook contract)
- Maintain `docs/technical/webhooks-walkthrough.md` (verified implementation walkthrough)
- Update `GLOSSARY.md` with implementation concepts

---

## Testing Strategy

| Component | Test Level | Setup |
|-----------|-----------|-------|
| **PayloadValidator** | Unit | No dependencies |
| **WebhookAcceptor** | Unit | Local Engine TAR fake |
| **Engine TAR webhook acceptance** | Persistence contract | Each supported APP Database dialect; race and rollback cases |
| **WebhookHandler** | Unit | Local validator/acceptor dependencies; no Fastify |
| **RequestOrchestrator** | Unit | Generic runtime request + mocked WebhookHandler |
| **TriggerProcessor** | Integration | In-memory SQLite + mocked Adapters + mocked HTTP calls |
| **AdapterRegistry** | Unit | No dependencies |
| **HealthCheck** | Unit | No dependencies |

---

## References

- [ADR-0001](./0001-trigger-action-result-event-model.md): TAR model
- [ADR-0002](./0002-sqlite-primary-logging-architecture.md): APP Database authority
- [ADR-0005](./0005-pluggable-multi-system-architecture.md): Planned multi-system design
- [ADR-0006](./0006-async-trigger-processing-and-adapter-preparation.md): Current processing and retry ownership
- [ADR-0012](./0012-engine-owned-sync-lifecycle.md): Engine-owned Sync
  lifecycle, separate from webhook ingestion and Trigger Processing
- [GLOSSARY](../../GLOSSARY.md): implementation vocabulary
- [Technical architecture](../technical/architecture.md)
- [Webhook guide](../technical/webhooks.md)

---

**Decision:** Approved ✓

Co-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>
