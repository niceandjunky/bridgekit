# GLOSSARY.md

A shared vocabulary for Bridgekit's domain and architecture. All contributors (including AI agents) should use these terms consistently.

---

## Core Concepts

### **Trigger**
A single, immutable record of an event received from a source system.

Its raw source payload is the input to **Trigger Processing**. A Trigger may produce zero or more Actions; once that complete set is durably recorded, the Trigger's processing is complete and it does not track later Action Delivery attempts.

**Example:** "A webhook arrives: HR says 'new-employee-joins'. This is one Trigger, identified as `uuid-123`, sourceSystem='hr', eventType='new-employee-joins'."

---

### **Action**
A durable, destination-specific work unit produced by an Adapter from a Trigger.

Each Action owns its delivery state, attempts, and retry policy independently of both the Trigger and other Actions generated from that Trigger.

**Example:** "An Action is `{ targetSystem: 'learning', transformedPayload: { employeeId: '123', firstName: 'Jane', lastName: 'Doe' } }`. It was born from transforming an HR Trigger and is delivered independently."

---

### **Adapter**
A domain translation that prepares resolved references and deterministically converts one Trigger into one destination Action.

**Characteristics:**
- Preparation may use `AppClient` to resolve identity mappings required by the destination operation.
- Transformation is synchronous, deterministic, and free of I/O.
- Does not own delivery, retries, mocking, mapping creation after delivery, or TAR persistence.
- Registry key: `${sourceSystem}-${eventType}-to-${targetSystem}` (e.g., `hr-new-employee-joins-to-learning`).

**Relationship to Trigger & Action:**
- Called once per matching `(sourceSystem, eventType, targetSystem)` triplet.
- Preparation produces resolved context; transformation produces the Action payload, target operation, and optional mapping intent.
- Trigger Processing owns Action construction; Action Delivery owns everything after the Actions become durable.

**Example:** A creation adapter for HR → Learning resolves the manager's Learning ID during preparation, then deterministically transforms the employee data into a Learning create-employee operation.

---

### **TAR (Trigger-Action-Result)**
The three-part audit model for an integration attempt.

**Phases:**
1. **Trigger:** Records the immutable source event before processing.
2. **Action:** Records each durable destination-specific work unit before delivery.
3. **Result:** Records each Action Delivery outcome and retry state.

**Guarantees:**
- The APP Database is the authoritative TAR store.
- A transaction can be reconstructed as one Trigger, zero or more Actions, and the Results of those Actions.
- Action creation and Action Delivery are recorded separately.

---

### **Registry**
A named map of **Adapters**, keyed by routing pattern: `${sourceSystem}-${eventType}-to-${targetSystem}`.

**Characteristics:**
- Centralized discovery: Trigger Processing calls `findAdapters(system, event)`.
- Current entries are declared in `src/adapters/registry.ts`; there is no self-registration scan.
- Flat, horizontal structure (no inheritance; no base class).

**Example entries:**
- `hr-new-employee-joins-to-learning`
- `hr-employee-updated-to-learning`

---

### **Source System**
An external business system from which Bridgekit receives an event. Generic domain names decouple Bridgekit from vendor changes.

**Current domains:**
- `hr` → Human Resources (vendor: Zellis)
- `learning` → Learning Management System (vendor: Cornerstone On Demand)

**Planned domains:**
- `recruitment` → Recruitment (vendor: TBD)
- `crm` → Customer Relationship Management (vendor: TBD)
- `booking` → Booking/Scheduling (vendor: TBD)

---

### **Destination System** / **Target System**
An external business system that receives data from Bridgekit after transformation. Learning is the only Current target.

---

### **Event Type**
A category of event emitted by a source system. Determines which Adapters will process a Trigger.

**HTTP path format:** the `event` path segment (for example, `new-employee-joins`).
**Registry naming format:** `${sourceSystem}-${eventName}-to-${targetSystem}`.

**Current Zellis HR path events and registry names:**
- `new-employee-joins` -> `hr-new-employee-joins-to-learning`
- `employee-updated` -> `hr-employee-updated-to-learning`

**Planned examples:**
- `recruitment-candidate-hired` (a candidate is hired in Recruitment)
- `recruitment-job-posted` (a new job opening is created)
- `recruitment-job-closed` (a job opening is filled and closed)
- `crm-customer-updated` (customer record changes)

---

### **Source ID**
The unique event identifier from the source system. For CloudEvents v1.0 webhooks (e.g., Zellis), this is the root-level `id` field (UUID/GUID).

**Purpose:**
- Deduplication: prevents processing the same event twice if the source retries delivery.
- Audit trail: maps Bridgekit transactions back to source system events.

**Key property:** Bridgekit treats a source ID as duplicate only with the same `source_system` during the fixed one-hour deduplication window.

---

### **Vendor Mapping**
A GLOSSARY entry documenting which external vendor implements a canonical domain.

**Example:**
- `hr` domain is implemented by Zellis (HR information system).
- `learning` domain is implemented by Cornerstone On Demand (LMS).

**Purpose:** Allows adapters to reference generic domains (e.g., `hr-employee-updated-to-learning`) instead of vendor names (e.g., `zellis-employee-updated-to-cornerstone`). When a vendor changes, only the GLOSSARY mapping updates; adapters remain unchanged.

---

## Resilience & Operational Concepts

### **Idempotency Key**
A stable identifier used to ensure that repeated execution of the same operation does not create duplicate effects.

An Action Delivery uses an idempotency key whenever the destination supports one, especially for ambiguous outcomes where the destination may have succeeded before the client lost the response.

_Avoid_: logging token, Core key

---

### **APP Database**
The authoritative Bridgekit store for Triggers, Actions, Results, mappings, retry metadata, and operational history.

SQLite is the currently supported APP Database driver. Other database engines are selectable only when Bridgekit implements and validates their driver, migration, configuration, and operational contract.

_Avoid_: local fallback, buffer, Core replica, shipping store

---

### **Trigger Processing**
The stage that validates a persisted Trigger, resolves all matching Adapters, and atomically creates its complete set of durable Actions.

A Trigger with no matching Adapter completes successfully with zero Actions. A processing failure may be retried up to the Trigger Processing attempt limit; no partial Action set crosses the durability boundary.

### **Action Delivery**
The stage that attempts one durable Action against its destination and records a Result. One Action's delivery attempts are independent of the Trigger and every other Action.

_Avoid_: shipping, dispatch, processing (unless the stage is named)

### **Retry Attempt**
One complete pass through either Trigger Processing or Action Delivery. The two stages use separate attempt limits and never share an attempt counter.

A retryable failure is eligible on the next fixed worker interval until its stage-specific limit is reached. A terminal failure is not retried.

### **Ambiguous Delivery**
An Action Delivery outcome where the destination may have committed the operation even though Bridgekit did not receive a conclusive response. Redelivery requires a stable idempotency key and remains separate from ordinary known-failure retries.

---

### **Mock Outbound Mode**
A testing configuration (`MOCK_OUTBOUND=true`) that simulates HTTP delivery without calling external systems.

**Behavior:**
- Adapters prepare and transform as usual (unchanged).
- After an Action is durably recorded, the delivery step skips the external HTTP call.
- The Result records a simulated successful response for non-loopback external delivery.
- Useful for integration testing, local dev, and AI-agent experimentation.

---

### **Bree Worker**
An isolated Node.js Worker Thread managed by the Bree scheduler. Workers run Trigger Processing, Action Delivery, and maintenance work without crashing the HTTP process.

**Guarantees:**
- Runs in complete isolation; a crash does not affect Fastify.
- Top-level worker failures are caught; a best-effort failure record is written where the database is available.
- The isolated exit cannot crash the Fastify parent.

---

### **Data Retention & Cleanup Policy**
The APP Database's explicit rule for how long a Trigger history remains available. Cleanup deletes expired Results, Action delivery attempts, Actions, and Triggers in one transaction. It does not depend on export or external acknowledgement.

---

## Naming Conventions

### **Adapter Naming**
Format: `${sourceSystem}-${eventType}-to-${targetSystem}`

Examples:
- `hr-new-employee-joins-to-learning`
- `hr-employee-updated-to-learning`

**Rules:**
- Use kebab-case (lowercase, hyphens between words).
- Event type should be descriptive (past tense is preferred: `hired`, `posted`, `updated`).
- Include both source and target for clarity (even if redundant).

---

### **File Structure**
Adapters live in `/src/adapters/` with naming: `{sourceSystem}-{eventType}-to-{targetSystem}.adapter.ts`

Example:
```
/src/adapters/
  ├── hr-new-employee-joins-to-learning.adapter.ts
  ├── hr-employee-updated-to-learning.adapter.ts
  └── template.adapter.ts (scaffold for AI agents)
```

---

---

## Implementation Concepts

These terms describe the runtime architecture and class structures that implement the core domain concepts above.

### **WebhookHandler**
The business logic orchestrator for HTTP webhook ingestion. Stateless; delegates specialized concerns to other classes.

**Responsibilities:**
- Receives `(system, event, payload)` from a request
- Validates payload against CloudEvents schema and event type format
- Verifies HMAC when enabled
- Checks deduplication to reject duplicate source events
- Logs the Trigger to the APP Database via `TARLogger`
- Returns `{ transactionId, statusCode: 202 }` immediately
- Knows nothing about Adapters, Actions, or what happens after the response

**Exceptions:** Validation and HMAC failures throw `ValidationError`; persistence failures throw `TriggerLogError`.

**Example:** `await webhookHandler.handleWebhook('hr', 'new-employee-joins', payload, rawBody, signature)` returns `{ transactionId: 'abc-123', statusCode: 202 }`.

---

### **RequestOrchestrator**
Adapts Fastify request/reply objects to WebhookHandler's pure business logic. Translates exceptions to HTTP status codes.

**Responsibilities:**
- Receives `FastifyRequest` and `FastifyReply`
- Extracts parameters and body
- Calls `WebhookHandler.handleWebhook(...)`
- Catches domain exceptions and translates to HTTP 4xx/5xx
- Sends HTTP response (202, 400, or 500)

**Characteristics:**
- Thin adapter layer; zero business logic
- Tests don't require Fastify instance (business logic tests use WebhookHandler directly)
- Handles all HTTP-specific concerns (status codes, headers, response serialization)

**Example:** Route calls `orchestrator.handleWebhookRequest(req, reply)`, which delegates to business logic and responds.

---

### **TARLogger**
Owns the mechanics of logging Trigger-Action-Result events to SQLite. Pure data layer.

**Responsibilities:**
- `logTrigger(db, txnId, system, event, sourceId, payload)` — inserts Trigger with `status='pending'`
- `logAction(db, txnId, actionIdx, targetSystem, payload)` — inserts Action record
- `logResult(db, txnId, actionIdx, httpStatus, responsePayload, status)` — inserts Result record
- Handles APP persistence calls, timestamped delivery state, and idempotency keys

**Characteristics:**
- Stateless; all state is passed in or read from database
- Zero business logic; pure SQL mechanics
- Testable in isolation with an in-memory SQLite database

**Example:** `tarLogger.logTrigger(db, 'abc-123', 'hr', 'employee-joined', 'src-id-456', {...})` inserts one row into the `triggers` table.

---

### **DeduplicationEngine**
Prevents processing duplicate events from source systems. Owns dedup cache logic.

**Responsibilities:**
- `checkDup(db, sourceSystem, sourceId): { isDuplicate: boolean }` — queries cache and returns result
- `addToCache(db, sourceSystem, sourceId)` — adds entry to dedup cache with timestamp
- Manages time-based expiry (e.g., cache entries valid for 1 hour)

**Characteristics:**
- Stateless; cache state lives in SQLite `dedup_cache` table
- Idempotent: calling `checkDup` twice returns the same result
- Handles collision/race conditions via database constraints

**Example:** `engine.checkDup(db, 'hr', 'src-123')` returns `{ isDuplicate: false }` on first call, `{ isDuplicate: true }` on second call within the TTL.

---

### **PayloadValidator**
Validates CloudEvents format and requires a non-empty event type. Pure validation logic.

**Responsibilities:**
- `validate(payload): CloudEvent` — returns the parsed CloudEvent or throws `ValidationError`
- Checks CloudEvents v1.0 schema compliance
- `validateEventType(eventType)` checks that the path event is non-empty

**Characteristics:**
- Uses Zod for schema validation
- Stateless; zero side effects
- Testable standalone with no database or dependencies

**Example:** `validator.validate({...})` returns the validated CloudEvent.

---

### **TriggerProcessor**
The asynchronous owner of Trigger Processing.

**Responsibilities:**
- Claims pending Triggers atomically and reclaims stale processing claims.
- Resolves matching Adapters in stable target/name order.
- Runs Adapter preparation and transformation.
- Atomically records the complete Action set before completing Trigger Processing.
- Never delivers Actions after they have crossed that durability boundary.

**Characteristics:**
- Runs independently of Fastify in an isolated Bree worker.
- Uses stable Action identities to make recovery safe.
- Treats a Trigger with no matching Adapter as successful with zero Actions.

**Example:** A processor claims an HR Trigger, prepares all matching Learning Actions atomically, records them, and completes Trigger Processing without waiting for their delivery.

---

### **AdapterRegistry**
Central discovery map of Adapters, keyed by routing pattern. Module-level singleton.

**Responsibilities:**
- `findAdapters(system, event)` — returns sorted matches with stable `actionIndex` values
- `registerAdapter(system, event, adapter)` — adds an Adapter entry at runtime

**Characteristics:**
- Module-level registry, instantiated once per process
- Current entries are constructed directly in the registry module
- Zero persistence; runtime additions last only for that process

**Example:** `findAdapters('hr', 'new-employee-joins')` returns the Learning creation Adapter with `actionIndex: 0`.

---

### **HealthCheck**
Lightweight health reporting for operational visibility. Extendible for multiple health signals.

**Responsibilities:**
- `check(): { status: 'healthy' | 'degraded', details: {...} }` — aggregates health signals
- Checks APP Database availability
- The server returns HTTP 200 only for `healthy`, otherwise 503

**Characteristics:**
- Synchronous; returns quickly (no external calls unless cached)
- Extendible: add new health checks without redesigning the interface
- Operates independently of webhook handling

**Example:** `GET /health` includes `{ "status": "healthy", "details": { "appDatabase": true, "sqlite": true }, "timestamp": "..." }`.

---

## Planned Multi-System Architecture

### **APP identity store (Current) and multi-system extension (Planned)**
The Current APP Database provides identity mappings used by HR-to-Learning Adapters. The broader entity schema authority, polling, and reconciliation system remains Planned.

**Planned extension characteristics:**
- **Database-agnostic connection:** SQLite is current; PostgreSQL, MySQL, and MariaDB require separate driver and migration work.
- **Canonical identity authority:** Gives one entity instance an APP-owned canonical ID and links that ID independently to each external system.
- **Mapping ledger:** Stores APP canonical ID ↔ external system ID associations; it does not store direct HR ID ↔ Learning ID associations.
- **Schema authority:** Contains Zod definitions for all transferable entity fields (e.g., Employee, Customer), but does *not* persist entity data—only metadata for routing.
- **Always required:** Bridgekit cannot operate without APP (all adapters depend on it for mapping queries).
- **System registry:** Contains configuration for all enabled systems.

**Planned example:** Employee Jane has canonical ID `employee-123` in APP. APP stores one mapping from `employee-123` to HR employee `5` and another from `employee-123` to Learning user `LEARN-42`. It derives the HR-to-Learning relationship through the shared canonical ID without persisting Jane's name or contact info.

---

### **System Mapping** / **Mapping**
An identity linking record connecting an APP canonical entity ID to that entity's ID in one external system.

**Structure:**
- `entity_id` — which entity type (e.g., 1 = Employee, 2 = Customer).
- `system_id` — the external system in which `external_id` is valid.
- `internal_id` — the APP-owned canonical ID for the entity instance.
- `external_id` — the entity's ID in the external system identified by `system_id`.
- `identifier` — human-readable reference for validation (e.g., "Jane Doe", "jane@example.com").
- `state` — reconciliation state: `UNMAPPED`, `PENDING_MANUAL_REVIEW`, `MAPPED`, or `ARCHIVED`.
- `created_at`, `updated_at` — audit trail.

**Purpose:** Allows APP to resolve one canonical identity across external systems. Adapters may use only a unique `MAPPED` association; `UNMAPPED`, `PENDING_MANUAL_REVIEW`, and `ARCHIVED` associations are not usable mappings.

**Example:** Canonical employee `employee-123` has `{ system_id: 'hr', internal_id: 'employee-123', external_id: '5', state: 'MAPPED' }` and `{ system_id: 'learning', internal_id: 'employee-123', external_id: 'LEARN-42', state: 'MAPPED' }`. The shared `internal_id` establishes that HR#5 and Learning#42 represent the same employee.

**Invariants:**
- One external record `(entity_id, system_id, external_id)` has at most one `MAPPED` canonical identity.
- An existing `MAPPED` association is never automatically demoted or reassigned.
- Partial or ambiguous reconciliation candidates may share a provisional canonical ID while their mappings are `PENDING_MANUAL_REVIEW`.

---

### **Sync Log**
**Status:** Planned.

Raw polling data: one row per external system record fetched.

**Structure:**
- `system_id` — which system (HR, Learning, etc.).
- `entity_id` — which entity type (Employee, Customer, etc.).
- `external_id` — the entity's ID in that external system.
- `identifier` — extracted from raw payload per entity's matching rules (e.g., "Jane Doe", "jane@example.com").
- `payload` — full JSON record from the external system.
- `sync_run_id` — batch ID for idempotency (prevents duplicate sync logs if polling crashes mid-run).
- `reconciliation_state` — current outcome: `UNMAPPED`, `PENDING_MANUAL_REVIEW`, or `MAPPED`.
- `reconciled_at` — timestamp when reconciliation reached `MAPPED`; otherwise `null`.

**Purpose:** Serves as the input to reconciliation workers; also the audit trail for "what data existed in each system at time T."

**Example:** Polling HR fetches 100 employees. Each becomes one sync_log row: `{ system_id: 1 (HR), entity_id: 1 (Employee), external_id: "5", identifier: "Jane Doe", payload: {...}, sync_run_id: 123 }`.

---

### **Polling Worker**
**Status:** Planned.

A Bree worker that periodically fetches all records from an external system and writes them to the APP sync log.

**Responsibilities:**
- Connect to external system (HR, Learning, CRM, etc.) via configured database/API.
- Fetch all entities of a type (or entities modified since last sync).
- Extract `identifier` fields per entity's Zod schema (e.g., firstName + lastName for Employee).
- Write rows to `sync_logs` table with unique `sync_run_id` per polling run.
- Log execution (success/failure) to `polling_runs` audit table.

**Characteristics:**
- **Scheduled:** Runs on a fixed interval per system (e.g., HR polls every 6 hours, Learning polls every 1 hour).
- **Idempotent:** If polling crashes and restarts, `UNIQUE(system_id, entity_id, external_id, sync_run_id)` prevents duplicate rows.
- **Fetch-only:** Does not create mappings or modify external systems; purely ingests data.
- **Independent:** Runs in parallel with adapters; webhook arrival does not block polling.

No Current polling worker module is registered; intervals remain parsed configuration only.

---

### **Reconciliation Worker**
**Status:** Planned.

A Bree worker that runs periodically, comparing the latest record snapshot from two external systems and creating APP canonical identities plus system mappings.

**Responsibilities:**
- Read the latest sync log per `(system_id, entity_id, external_id)` from two systems (e.g., HR and Learning).
- Apply matching rules per entity (e.g., "Employee matches if name + email both exact match").
- Categorize results as `MAPPED` (unique high-confidence match), `PENDING_MANUAL_REVIEW` (partial or ambiguous candidates), or `UNMAPPED` (no candidate).
- Reuse an existing unambiguous canonical ID or create a new canonical UUID for a new identity.
- Create one mapping per external system for a resolved identity; group partial or ambiguous candidates under a provisional canonical ID for review.
- Promote reused pending mappings when a later unique full match resolves them and archive superseded pending candidates.
- Run completeness check: verify that sync policies are satisfied (e.g., if HR→Learning requires fullCoverage, ensure all HR employees are mapped).
- Record orphaned-in-source, orphaned-in-target, and unmatchable classifications as run-level reporting, not additional sync-log states.
- Log execution (matched count, unmapped count, pending-review count, policy satisfied) to the `reconciliation_runs` audit table.

**Characteristics:**
- **Canonical:** HR#5 and Learning#42 are connected through a shared APP canonical ID, not by a direct cross-system mapping.
- **Configurable:** Matching rules per entity define which fields must match for MAPPED vs. PENDING_MANUAL_REVIEW.
- **Data quality enforcement:** If fullCoverage=true but some employees unmapped, it logs an error (but doesn't block adapters).
- **Transactional and idempotent:** Mapping, sync-log, and run outcomes are committed together, reruns reuse existing rows, and existing `MAPPED` records are never demoted automatically.
- **Adapter-safe:** Adapters ignore non-`MAPPED` associations and fail when no unique mapped target exists.

No Current reconciliation worker module is registered.

---

### **Reconciliation State Machine**
States a mapping transitions through as it moves from discovery to active use.

**States:**
1. **`UNMAPPED`** (confidence: 0%) — No matching record found in the target snapshot; entity may exist only in the source or be unmatchable.
2. **`PENDING_MANUAL_REVIEW`** (confidence: 0–99%) — A partial or ambiguous candidate set was found; human review must confirm one identity and reject the other candidates.
3. **`MAPPED`** (confidence: 100%) — High-confidence match confirmed (all configured matching fields exact match); adapters can use this mapping.
4. **`ARCHIVED`** (confidence: N/A) — Entity no longer active (employee left, customer deactivated); mapping kept for audit trail but adapters don't use it.

**Transitions:**
- `UNMAPPED` → `PENDING_MANUAL_REVIEW` (reconciliation finds partial match).
- `PENDING_MANUAL_REVIEW` → `MAPPED` (a later unique full match resolves the candidate, or a human approves it).
- `PENDING_MANUAL_REVIEW` → `ARCHIVED` (the candidate is rejected or superseded).
- Any state → `ARCHIVED` (entity deactivated in source or target system).

**Purpose:** Allows adapters to safely assume any `MAPPED` mapping is correct; forces reconciliation to handle ambiguity upfront (not silently during adapter runs).

`sync_logs.reconciliation_state` uses only `UNMAPPED`, `PENDING_MANUAL_REVIEW`, and `MAPPED`. `ARCHIVED` applies to mappings, not sync logs.

---

### **Matching Rules**
Configuration specifying how records in two systems are considered "the same entity."

**Structure (per entity):**
```typescript
export const EmployeeMatchingRules = {
  fullMatch: ['firstName', 'lastName', 'email'],     // All must match exactly → MAPPED
  partialMatch: ['email']                             // Any one must match → PENDING_MANUAL_REVIEW
};
```

**Semantics:**
- **Full match:** All fields in `fullMatch` array must exactly match (case-sensitive, whitespace-sensitive).
- **Partial match:** Any field in `partialMatch` array must exactly match (triggers reconciliation state = `PENDING_MANUAL_REVIEW`).
- **Precedence:** A full match wins when both full and partial criteria are satisfied.
- **No match:** Neither full nor partial criteria are met → reconciliation state = `UNMAPPED`.
- **Comparable values:** Only non-null primitive values (`string`, `number`, `boolean`, or `bigint`) are compared with strict equality. Missing fields, `null`, `undefined`, objects, and arrays never match.
- **Field paths:** Rule fields are direct top-level keys. Polling or schema normalization must flatten nested payload fields before matching.
- **Validation:** Rules require at least one `fullMatch` field, reject duplicate fields within either array, allow an empty `partialMatch`, and may reuse a field in both arrays. Invalid input fails with a Zod error.
- **Function contract:** `matchRecords(recordA, recordB, rules)` is pure and returns only a reconciliation state. Candidate selection, ambiguity handling, persistence, and audit detail belong to the reconciliation worker.

**Example:** HR and Learning both have an employee. Full match requires firstName + lastName + email to be identical. Partial match accepts just email. So:
- Jane Doe, jane@example.com in HR, Jane Doe, jane@example.com in Learning → MAPPED (full match).
- Jane Doe, jane@example.com in HR, Jane Doe-Smith, jane@example.com in Learning → PENDING_MANUAL_REVIEW (email matches, name differs).
- Jane Doe, jane@example.com in HR, Jane Smith, jane@example.com in Learning → PENDING_MANUAL_REVIEW (email matches, name differs).

---

### **Sync Policy**
A per-system-pair contract specifying which entities must sync and in what direction.

**Structure:**
```typescript
{
  source: 'hr',
  target: 'learning',
  entity: 'Employee',
  fullCoverage: true,       // Must HR have *all* employees that Learning has?
  exclusive: true           // Can Learning have employees *outside* HR?
}
```

**Coverage & Exclusivity:**
- **`fullCoverage: true`** — All source entities must map to target (reconciliation error if not).
- **`fullCoverage: false`** — Target may have fewer entities than source (some source records OK to be unmapped).
- **`exclusive: true`** — Target must *only* have entities from source (target orphan = error).
- **`exclusive: false`** — Target can have additional entities (target orphan = OK).

**Examples:**
- HR→Learning, `fullCoverage=true, exclusive=true` — Learning has *exactly* the employees in HR.
- HR→CRM, `fullCoverage=false, exclusive=false` — CRM may have subset of HR employees + additional customers.
- HR→Finance, `fullCoverage=true, exclusive=false` — Finance has all HR employees (but maybe also contractors).

**Purpose:** Reconciliation uses policies to validate completeness. Adapters don't need to know policies; they just fail if a mapping is missing (which is correct regardless of policy).

---

### **Adapter Patterns: Creation vs. Mutation**

#### **Creation Adapter**
An Adapter for creating a new primary entity in a destination system.

Its preparation phase resolves referenced mappings, and its deterministic transform phase returns the target creation operation plus a mapping intent. After Action Delivery succeeds, the delivery stage persists the new mapping. A mapping-persistence retry never performs the target creation again.

---

#### **Mutation Adapter**
An Adapter for updating an existing primary entity in a destination system.

Its preparation phase requires the primary entity and any referenced entities to be mapped. Its deterministic transform phase returns an update operation addressed by the resolved destination IDs.

---

### **AppClient**
The identity-ledger interface used during Adapter preparation and processor-owned post-delivery mapping persistence.

`getMapping` returns a mapped external identifier or `null`. `createMapping` idempotently records a newly created external identity. Operations use canonical entity and target-system identifiers and classify failures with `operation`, `reason`, and `cause` so retry policy is explicit.

`MAPPING_NOT_FOUND` and `CONSTRAINT_VIOLATION` are terminal. `DATABASE_UNAVAILABLE` is retryable. The default production implementation is `AppDatabaseClient`; tests may use `MockAppClient`.

### **LearningClient**
The injected destination boundary for Learning employee creation and updates. The HTTP implementation receives Action Delivery's stable `Idempotency-Key`; the in-memory implementation records requests for tests. A creation response can provide the external identifier used by the mapping intent.

---

### **Primary Entity vs. Referenced Entity**
Distinction used by adapters to decide error handling.

- **Primary entity:** The entity being created/updated by the current adapter. Creation adapters create new primary entities; mutation adapters update existing ones.
- **Referenced entity:** Entities pointed to by the primary (e.g., manager, department). Referenced entities must already be mapped.

**Adapter rule:** Missing primary mapping = OK (creation will create it). Missing referenced mapping = ERROR (manager must exist first).

---

---

## Related Documents

- **ADR-0001:** "Trigger-Action-Result Event Model & Adapter Registry Pattern" — the architectural decision and rationale.
- **ADR-0004:** "Webhook Handler Decomposition: RequestOrchestrator, TARLogger, and TriggerProcessor" — separates concerns for testability and maintainability.
- **ADR-0006:** "Async Trigger Processing and Identity-Aware Adapter Preparation" — defines the preparation, delivery, TAR, and retry ownership boundary.
- **docs/agents/domain.md:** How engineering skills should use this glossary when exploring the codebase.
- **docs/technical/architecture.md:** High-level system design and data flow.
- **docs/technical/webhooks.md:** Webhook ingestion patterns and request flow.
- **src/adapters/template.adapter.ts:** Scaffolding template (copy this to create System C adapters).

---

## Versioning

**Last Updated:** 2026-11-25
**Version:** 2.1 (reconciled Current and Planned runtime terminology)
**Next Review:** When a Planned runtime capability becomes implemented.

Co-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>
