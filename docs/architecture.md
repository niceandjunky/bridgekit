# System Architecture Specification: Middleware Bridge

## 1. Executive Summary
This application acts as a stateless, highly resilient middleware bridge designed to orchestrate data movement between disparate third-party APIs. The system handles low-volume incoming webhooks asynchronously, executes background polling schedules, applies strict business validation rules, and maintains an immutable transactional log.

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

Every transaction processed by this middleware follows a strict **Trigger-Action-Result (TAR)** pattern. All states are logged to an isolated database named **Core** via the **Model Context Protocol (MCP)**.

### Step 1: The Trigger (Webhook Ingestion)
1. System A sends an external webhook.
2. Nginx forwards the payload to Fastify.
3. Fastify assigns a unique `transactionId` (UUIDv4).
4. **Core Integration:** The middleware invokes the MCP tool `core_log_trigger` to record the raw, untransformed payload and timestamp.

### Step 2: Transformation & Action
1. The middleware applies internal business logic schemas to transform Payload A into Payload B.
2. **Core Integration:** The middleware invokes the MCP tool `core_log_action` to record the prepared outbound payload *before* dispatching it.
3. The middleware transmits the data to System B via an HTTPS API call.

### Step 3: Result Capture
1. System B returns a response (e.g., `200 OK`, `401 Unauthorized`, `500 Error`).
2. **Core Integration:** The middleware invokes the MCP tool `core_log_result` to log the HTTP status code, response body, and execution status (`SUCCESS` or `FAILED`).

---

## 4. MCP Server Contract ("Core" Schema)

AI agents and the application engine must interact with the **Core** ledger using the following standard MCP tools. No direct SQL or database connection strings are permitted inside application code.

### Available MCP Tools:

#### 1. `core_log_trigger`
*   **Purpose:** Registers an incoming webhook event.
*   **Arguments:**
    ```json
    {
      "transactionId": "string (uuid)",
      "sourceSystem": "string",
      "eventType": "string",
      "rawPayload": "object"
    }
    ```

#### 2. `core_log_action`
*   **Purpose:** Registers an intended outbound payload.
*   **Arguments:**
    ```json
    {
      "transactionId": "string (uuid)",
      "targetSystem": "string",
      "transformedPayload": "object"
    }
    ```

#### 3. `core_log_result`
*   **Purpose:** Closes out a transaction loop with final delivery metrics.
*   **Arguments:**
    ```json
    {
      "transactionId": "string (uuid)",
      "status": "SUCCESS | FAILED | RETRY_PENDING",
      "httpStatusCode": "number",
      "responsePayload": "object"
    }
    ```

#### 4. `core_get_transaction`
*   **Purpose:** Fetches a full TAR log entry. Essential for offline AI debugging, mocking, and replay tasks.
*   **Arguments:**
    ```json
    {
      "transactionId": "string (uuid)"
    }
    ```

---

## 5. Resilience & Fault Tolerance

### Isolation of Failures
Background polling routines and retry schedules run inside standalone **Bree Worker Threads**. If a third-party API timeout occurs during an hourly poll, the thread terminates cleanly, records a `FAILED` result to **Core**, and exits without stalling or crashing the main Fastify webhook app.

### Retry Mechanics
A dedicated Bree worker runs every hour to scan the **Core** database via MCP for transactions marked as `RETRY_PENDING` or `FAILED` (subject to business rules). It attempts back-off delivery loops up to a maximum of 3 times before generating a critical system alert.

### Mock Verification (Offline Mode)
For testing cycles driven by AI or local integration environments, setting the configuration flag `MOCK_OUTBOUND=true` instructs the application to bypass live System B API calls entirely. Instead, the engine will intercept the data flow right after running `core_log_action` and automatically trigger a simulated `200 OK` response schema via `core_log_result`.
