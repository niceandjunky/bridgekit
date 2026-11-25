# System Architecture Specification: Middleware Bridge

## 1. Executive Summary
Bridgekit is a stateless, highly resilient middleware bridge designed to orchestrate data movement across five or more third-party business systems (Recruitment, HR, Training, CRM, Booking). The system processes incoming webhooks via Fastify, executes background polling and retry schedules via isolated Bree workers, applies strict business validation rules through a registry-based Adapter pattern, and maintains an immutable transactional log in Core via the Model Context Protocol (MCP). Every transaction follows the **Trigger-Action-Result (TAR)** pattern, with built-in fallback buffering for Core outages and idempotent event handling.

---

## 2. System Topology

[ PUBLIC INTERNET ]
│
▼ HTTPS (Port 443) / Let's Encrypt SSL
┌───────────────────┐
│    Nginx Proxy    │
└─────────┬─────────┘
│
▼ HTTP (Port 3000) / Localhost Only
┌─────────────────────────────────────────────────────────┐
│ Local VM (Managed via PM2)                              │
│                                                         │
│  ┌───────────────────────┐     ┌─────────────────────┐  │
│  │  Node.js Webhook App  │     │   Bree Scheduler    │  │
│  │   (Fastify Engine)    │     │   (Hourly Polls)    │  │
│  └───────────┬───────────┘     └──────────┬──────────┘  │
└──────────────┼────────────────────────────┼─────────────┘
│                            │
└──────────────┬─────────────┘
│
▼ Model Context Protocol (MCP)
┌───────────────────┐
│  "Core" Audit DB  │
└───────────────────┘
---

### Infrastructure Components:
*   **Reverse Proxy:** Nginx handles SSL termination, automated Let's Encrypt certificate renewals via Certbot, and routes external webhooks to the internal application.
*   **Application Runtime:** Node.js (TypeScript) executed inside a PM2 process manager container for auto-restarts and logging.
*   **Webhook Engine:** Fastify handles incoming endpoints with rapid JSON parsing.
*   **Task Engine:** Bree manages isolated background worker threads for scheduling.

---

## 3. Data Lifecycle & The "Core" Audit Ledger (Approach 2: SQLite-Primary)

Every transaction processed by this middleware follows a strict **Trigger-Action-Result (TAR)** pattern. Bridgekit uses a **two-phase logging model**: Triggers are logged to local SQLite immediately (synchronous, fast), then asynchronously shipped to the **Core** audit ledger via the **Model Context Protocol (MCP)** by a background worker. This architecture provides resilience during Core outages while maintaining an immutable audit trail. See [GLOSSARY.md](/workspaces/bridgekit/GLOSSARY.md) for detailed definitions of Trigger, Action, Adapter, and other core concepts.

### Why SQLite-Primary? (Approach 2 Benefits)
- **Synchronous, Fast:** Webhook acknowledgment is instant (no waiting for remote Core RPC).
- **Core Resilience:** If Core is unreachable, Triggers buffer locally and ship automatically when Core recovers.
- **Causality Preservation:** SQLite FIFO order ensures strict event ordering across retries and replay.
- **Offline Development:** Local developers can test the full Trigger-to-Action pipeline without Core connectivity.

### Phase 1: Trigger Ingestion → SQLite (Synchronous)
1. External system (e.g., Recruitment) sends a webhook to Nginx, or an internal Bree polling worker fetches data.
2. Fastify handler or Bree worker assigns a unique `transactionId` (UUIDv4) and constructs a **Trigger** (immutable data container: `sourceSystem`, `eventType`, `rawPayload`, `transactionId`).
3. **SQLite Write (Synchronous):** Insert Trigger to `triggers` table with status `pending`. Return `202 Accepted` to external system immediately.
4. **Deduplication:** Check `dedup_cache` for duplicate `(source_system, source_id)` pairs within 1 hour; skip duplicate triggers.

### Phase 2: Trigger Shipping → Core (Asynchronous, Background Worker)
- A background Bree worker ("shipping worker") runs periodically (default: every 1 minute, configured via `SHIPPING_INTERVAL_MS`).
- Worker queries SQLite for all triggers with `shipped_to_core_at IS NULL`.
- For each unshipped trigger, the worker calls `core_log_trigger` via MCP RPC to Core (or mock Core, if `MOCK_OUTBOUND=true`).
- On success, update trigger status to `shipped` and record `shipped_to_core_at` timestamp.
- On failure (Core unreachable), leave trigger in `pending` state; will retry on next worker cycle.

### Phase 3: Adapter Transformation & Action Generation
1. The Trigger is dispatched to the **Registry** to find all matching **Adapters** (pattern: `${sourceSystem}-${eventType}-to-${targetSystem}`).
2. Each matched Adapter is a pure, deterministic transformation function that validates the Trigger's raw payload (Zod schema) and returns an **Action**: `{ targetSystem, transformedPayload }`.
3. **Action Logging:** Call `core_log_action` via MCP to record the transformed payload *before* attempting delivery.
4. If an Adapter throws a validation exception, the Trigger layer catches it and logs a FAILED Action to Core.

### Phase 4: Delivery & Result Capture
1. For each successfully transformed Action, the system dispatches an HTTPS call to the destination system with the transformed payload.
2. The destination system returns a response (e.g., `200 OK`, `401 Unauthorized`, `5xx Error`).
3. **Result Logging:** Call `core_log_result` via MCP to log the HTTP status code, response body, and execution status:
   - `SUCCESS` (2xx/3xx responses)
   - `FAILED` (4xx responses → terminal, do not retry)
   - `RETRY_PENDING` (5xx/timeout → eligible for retry)

---

## 4. MCP Server Contract ("Core" Schema)

The application and AI agents interact with the **Core** audit ledger exclusively via Model Context Protocol (MCP). No direct SQL or database connection strings are permitted inside application code.

### Available MCP Tools

#### 1. `core_log_trigger`
*   **Purpose:** Registers an incoming webhook or polling event.
*   **Arguments:**
    ```json
    {
      "transactionId": "string (uuid)",
      "sourceSystem": "string",
      "eventType": "string",
      "rawPayload": "object"
    }
    ```
*   **Idempotency Key:** `${transactionId}#${actionIndex}#trigger` (prevents duplicate logs if the call is retried).

#### 2. `core_log_action`
*   **Purpose:** Registers a transformed, ready-to-dispatch work unit (Action).
*   **Arguments:**
    ```json
    {
      "transactionId": "string (uuid)",
      "actionIndex": "number",
      "targetSystem": "string",
      "transformedPayload": "object"
    }
    ```
*   **Idempotency Key:** `${transactionId}#${actionIndex}#action`.
*   **Note:** One Trigger can generate multiple Actions (one per matched Adapter).

#### 3. `core_log_result`
*   **Purpose:** Closes out a Trigger-Action pair with final delivery metrics.
*   **Arguments:**
    ```json
    {
      "transactionId": "string (uuid)",
      "actionIndex": "number",
      "status": "SUCCESS | FAILED | RETRY_PENDING",
      "httpStatusCode": "number",
      "responsePayload": "object"
    }
    ```
*   **Idempotency Key:** `${transactionId}#${actionIndex}#result`.
*   **Status Semantics:**
    - `SUCCESS`: HTTP 2xx/3xx; Action is complete.
    - `FAILED`: HTTP 4xx or validation error; terminal, do not retry.
    - `RETRY_PENDING`: HTTP 5xx or timeout; eligible for retry (up to 3 attempts).

#### 4. `core_get_transaction`
*   **Purpose:** Fetches the full TAR log entry for a transaction. Essential for offline debugging, replay, and retry operations.
*   **Arguments:**
    ```json
    {
      "transactionId": "string (uuid)"
    }
    ```

---

## 5. Adapter Registry & System Extensibility

The **Adapter Registry** is a named map of transformation functions, keyed by routing pattern: `${sourceSystem}-${eventType}-to-${targetSystem}`. This pattern enables horizontal, extensible integration without modifying existing code.

### Adapter Characteristics
- **Pure Function:** Deterministic transformation only; no side effects, no knowledge of retries, mocking, or Core logging.
- **Self-Registering:** Each adapter announces its existence and routing config (polling interval if applicable).
- **Error Semantics:** Throws exceptions on validation failures (bad input). The Trigger layer catches these and logs a FAILED Action to Core.
- **Deployment:** TypeScript/Node.js, scaffolded with Zod validation, unit tests, and CI hooks (AI-agent-ready).

### Registry Lookup & Dispatch
When a Trigger arrives (webhook or poll):
1. Fastify/Bree queries the Registry: "find all adapters where `sourceSystem == X` AND `eventType == Y`".
2. For each matching adapter, instantiate the Trigger and call `adapter.transform(Trigger)` → `Action | throw`.
3. If successful, proceed to Action logging and dispatch (Step 2–3 of data lifecycle).

### Example Registry Entries
- `recruitment-candidate-hired-to-hr`
- `recruitment-candidate-hired-to-training`
- `recruitment-job-posted-to-training`
- `recruitment-job-posted-to-crm`

---

## 6. Resilience & Fault Tolerance

### Isolation of Failures
Background polling routines and retry schedules run inside standalone **Bree Worker Threads**. If a third-party API timeout occurs during an hourly poll, the worker catches the exception, logs a FAILED result to Core, and exits cleanly without stalling or crashing the main Fastify webhook app.

### Retry Mechanics & Recovery
A dedicated Bree retry worker periodically scans Core for Actions marked as `RETRY_PENDING` or `FAILED` (subject to business rules). For each eligible Action:
1. Fetch the original Action's transformed payload from Core (via `core_get_transaction`).
2. Create a fresh Trigger from the transformed payload (treating it as a new event).
3. Dispatch to the target system again.
4. Log the new attempt to Core with a new transactionId (new TAR sequence).

**Key Insight:** Retries are *not* re-invocations of the original Trigger. They replay the already-transformed payload, guaranteeing idempotency and keeping workers stateless. Retry eligibility is determined by HTTP response:
- **5xx/timeout:** Mark `RETRY_PENDING` (retryable, up to 3 attempts).
- **4xx/validation error:** Mark `FAILED` (terminal, do not retry).

### Core Outage Resilience (SQLite Primary Storage)
In Approach 2 (SQLite-primary), the local SQLite database (`.data/core-fallback.db`) is the **primary authoritative store for Triggers**, not a fallback buffer.

**Guarantees During Core Outage:**
1. **No Service Interruption:** Fastify continues accepting webhooks and writing Triggers to SQLite. Returns `202 Accepted` immediately.
2. **Automatic Shipping:** When Core becomes reachable again, the shipping worker automatically sends all unshipped Triggers to Core in FIFO order.
3. **Data Preservation:** Triggers are persisted to SQLite disk with WAL mode enabled, guaranteeing durability across process crashes.
4. **Causality Ordering:** Strict FIFO processing via `created_at` ordering ensures events are logged to Core in the same sequence they arrived.
5. **Idempotent Recovery:** Each Trigger carries an idempotency key (`transactionId#trigger`). If the same Trigger is shipped to Core twice, Core deduplicates it automatically.
6. **Operational Monitoring:** 
   - Alert if `triggers.shipped_to_core_at IS NULL` count exceeds 1000 and Core is unreachable for >5 minutes (backlog building).
   - Alert if shipping worker crashes or cannot connect to Core for >10 minutes.

### Mock Verification (Offline Mode)
For testing cycles driven by AI or local development, setting `MOCK_OUTBOUND=true`:
- Adapters transform as usual (no changes).
- After `core_log_action`, Trigger skips the actual HTTP call and simulates a `200 OK` response.
- `core_log_result` is called with mocked status and response.
- Adapters remain pure and testable in isolation; mocking is a Trigger-layer concern.

---

## 7. Related Documents

- **[webhooks.md](./webhooks.md):** Webhook architecture reference guide, routing, security, configuration, and troubleshooting
  - **[webhooks-example.md](./webhooks-example.md):** Business-focused walkthrough of the `new-employee-joins` scenario with HR, Learning, and CMS systems
  - **[webhooks-technical-walkthrough.md](./webhooks-technical-walkthrough.md):** Developer-focused deep-dive with TypeScript code examples (validators, adapters, TAR logging)
- **[GLOSSARY.md](../GLOSSARY.md):** Trigger, Action, Result, Adapter, Registry, Event Type, and other domain vocabulary
- **[README.md](../README.md):** Operational guide for DevOps/SRE teams (installation, configuration, troubleshooting, monitoring)
- **[ADR-0001: TAR Model & Adapter Registry](./adr/0001-trigger-action-result-event-model.md):** Foundational architectural decision
- **[ADR-0002: Approach 2 — SQLite-Primary Logging](./adr/0002-sqlite-primary-logging-architecture.md):** Why we chose async shipping instead of sync Core logging (rationale, tradeoffs)
- **[docs/agents/zellis-integration-phase-1.md](./agents/zellis-integration-phase-1.md):** Agent guide for scaffolding Zellis webhook handlers (Phase 1 scope reference)
