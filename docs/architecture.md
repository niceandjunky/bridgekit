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

## 3. Data Lifecycle & The "Core" Audit Ledger

Every transaction processed by this middleware follows a strict **Trigger-Action-Result (TAR)** pattern. All states are logged to the **Core** audit ledger via the **Model Context Protocol (MCP)**. See [GLOSSARY.md](/workspaces/bridgekit/GLOSSARY.md) for detailed definitions of Trigger, Action, Adapter, and other core concepts.

### Step 1: The Trigger (Webhook Ingestion or Polling)
1. External system (e.g., Recruitment) sends a webhook to Nginx, or an internal Bree polling worker fetches data.
2. Fastify handler or Bree worker assigns a unique `transactionId` (UUIDv4) and constructs a **Trigger** (immutable data container: `sourceSystem`, `eventType`, `rawPayload`, `transactionId`).
3. **Core Integration:** Call `core_log_trigger` to record the raw, untransformed payload and event metadata.

### Step 2: Adapter Transformation & Action Generation
1. The Trigger is dispatched to the **Registry** to find all matching **Adapters** (pattern: `${sourceSystem}-${eventType}-to-${targetSystem}`).
2. Each matched Adapter is a pure, deterministic transformation function that validates the Trigger's raw payload (Zod schema) and returns an **Action**: `{ targetSystem, transformedPayload }`.
3. **Core Integration:** For each Action, call `core_log_action` to record the transformed payload *before* attempting delivery.
4. If an Adapter throws a validation exception, the Trigger layer catches it and logs a FAILED Action to Core.

### Step 3: Delivery & Result Capture
1. For each successfully transformed Action, the system dispatches an HTTPS call to the destination system with the transformed payload.
2. The destination system returns a response (e.g., `200 OK`, `401 Unauthorized`, `5xx Error`).
3. **Core Integration:** Call `core_log_result` to log the HTTP status code, response body, and execution status:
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

### Core Outage Resilience (Fallback Buffer)
If the Core audit ledger becomes unreachable:

1. **Local Buffering:** Fastify/Bree catches MCP call failures and writes failed operations to a local SQLite buffer (`.data/core-fallback.db`) in strict FIFO order.
2. **Graceful Degradation:** The application continues accepting webhooks and buffering events locally. Fastify does not block or return 503 (no service interruption).
3. **Automatic Flush:** A Bree worker checks Core availability every 5 minutes. If reachable, it flushes the buffer in FIFO order.
4. **Idempotent Recovery:** Each buffered operation carries its idempotency key. Duplicates are skipped during flush.
5. **Observability:** If the buffer grows >100 unacked operations and Core is unreachable after 10 minutes, emit a critical alert (email, Slack, PagerDuty).

### Mock Verification (Offline Mode)
For testing cycles driven by AI or local development, setting `MOCK_OUTBOUND=true`:
- Adapters transform as usual (no changes).
- After `core_log_action`, Trigger skips the actual HTTP call and simulates a `200 OK` response.
- `core_log_result` is called with mocked status and response.
- Adapters remain pure and testable in isolation; mocking is a Trigger-layer concern.
