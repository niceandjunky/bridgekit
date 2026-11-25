# Webhook Architecture: Multi-System Design

## Overview

Bridgekit's webhook handler is designed to accept webhooks from **multiple upstream systems** (HR, recruitment, learning, CRM, etc.) and route them through a unified ingestion pipeline. This document explains the architecture, routing, and how to add new systems.

### Quick Links

- **[Business Example](../business/webhooks.md)** — Walk through the `new-employee-joins` scenario with HR, Learning, and CMS systems. Great for understanding end-to-end data flow without diving into code.
- **[Technical Walkthrough](./webhooks-walkthrough.md)** — Deep dive into the same scenario with TypeScript code examples (PayloadValidator, DeduplicationEngine, TARLogger, WebhookHandler, adapters). For developers and AI agents.

## Routing: `/webhooks/{system}/{event}`

All webhooks follow this generic route pattern:

```
POST /webhooks/{system}/{event}
```

**Examples:**

- `POST /webhooks/hr/new-employee-joins` — HR system: new employee event
- `POST /webhooks/hr/employee-updated` — HR system: employee update event
- `POST /webhooks/recruitment/candidate-applied` — Recruitment system: candidate applied event
- `POST /webhooks/learning/course-completed` — Learning system: course completion event

### Path Parameters

- **`{system}`** — The upstream system identifier (e.g., `hr`, `recruitment`, `learning`).
- **`{event}`** — The event type within that system (e.g., `new-employee-joins`, `candidate-applied`).

## Webhook Secrets: Per-System Security

Each system has its own webhook secret for HMAC-SHA256 signature validation:

```bash
# .env
HR_WEBHOOK_SECRET=your-secret-key-for-hr-system
RECRUITMENT_WEBHOOK_SECRET=your-secret-key-for-recruitment-system
LEARNING_WEBHOOK_SECRET=your-secret-key-for-learning-system
```

The handler will:
1. Extract `{system}` from the URL path
2. Look up the corresponding secret (e.g., `HR_WEBHOOK_SECRET`)
3. Validate the `x-zip-signature` header against the secret
4. Return `401 Unauthorized` if the secret is not configured for that system (when `HMAC_VERIFY=true`)
5. Return `400 Bad Request` if the signature is invalid

### Secret Rotation

Webhook secrets should be rotated periodically as part of your security posture. Bridgekit supports gradual secret rotation without service interruption:

#### Step 1: Add the New Secret

Update `.env` with both old and new secrets (comma-separated):

```bash
# Old secret: accepts both old and new signatures
HR_WEBHOOK_SECRET=old-secret-key,new-secret-key
```

Bridgekit tries each secret in order. The first one that validates the signature wins.

#### Step 2: Notify Upstream Systems

Give upstream systems time to rotate their webhook configuration:

```
"Please update your webhook signing secret from 'old-secret-key' to 'new-secret-key' 
by [date]. We continue accepting both secrets until then."
```

#### Step 3: Remove the Old Secret

Once all upstream systems have updated, remove the old secret:

```bash
# New secret only: old signatures will fail
HR_WEBHOOK_SECRET=new-secret-key
```

#### Verification

Test that webhooks from the new secret work:

```bash
# Start server with updated secret
npm run dev

# In another terminal, send a signed webhook with the new secret
PAYLOAD='{"specversion":"1.0","type":"com.example.hr.employee.joined","source":"https://example.com/hr","id":"test-event-123","data":{"employeeId":"emp123"}}'
SIGNATURE=$(printf '%s' "$PAYLOAD" | openssl dgst -sha256 -hex -hmac new-secret-key | cut -d' ' -f2)
curl -X POST http://localhost:3000/webhooks/hr/new-employee-joins \
  -H "Content-Type: application/json" \
  -H "x-zip-signature: $SIGNATURE" \
  -d "$PAYLOAD"
```

Expected response: `HTTP 202 Accepted`

## CloudEvents Payload Format

All webhooks must be valid [CloudEvents v1.0](https://cloudevents.io/) payloads in JSON format:

```json
{
  "specversion": "1.0",
  "type": "com.example.sampletype1",
  "source": "https://example.com/source",
  "id": "A234-1234-1234",
  "time": "2018-04-05T17:31:00Z",
  "data": {
    "appinfoA": "abc",
    "appinfoB": 123,
    "appinfoC": true
  }
}
```

**Required fields:**

- `specversion` — Must be `"1.0"`
- `type` — The event type (string)
- `source` — The origin of the event (URL)
- `id` — Unique event identifier (used for deduplication)

**Optional fields:**

- `time` — Event timestamp (RFC 3339)
- `datacontenttype` — Media type of `data` (e.g., `"application/json"`)
- `data` — Event payload (any JSON value)
- Other [CloudEvents](https://cloudevents.io/) optional attributes

## Handler Behavior: Accept → Log → Respond → Hand Off

The webhook handler follows a simple, predictable pipeline:

1. **Accept** — Parse and validate the CloudEvents payload
2. **Log** — Store the trigger to SQLite (local fallback buffer)
3. **Respond** — Return `202 Accepted` to the caller
4. **Hand Off** — Pass the event to adapters for processing

### Response Status Codes

- **`202 Accepted`** — Webhook accepted and stored; will be processed asynchronously
- **`202 Accepted` (duplicate)** — Event was seen recently; still returns 202, no duplicate log
- **`400 Bad Request`** — Invalid CloudEvents payload or event type format
- **`401 Unauthorized`** — Webhook secret not configured for this system (HMAC_VERIFY=true)
- **`400 Bad Request`** — Invalid HMAC signature (HMAC_VERIFY=true)
- **`500 Internal Server Error`** — Database or unexpected error; retry later

### Deduplication

The handler prevents duplicate processing using:

- **Source System** — The `{system}` path parameter
- **Source ID** — The CloudEvents `id` field

If a webhook with the same `(system, id)` arrives within the deduplication window (configurable), the handler returns `202` immediately without logging a duplicate.

## Adapter Registry

Domain-specific business logic lives in **adapters**. The handler has no knowledge of adapters; it only logs events and queues them for processing.

### Finding Adapters

Adapters are looked up by `(system, event)` combination:

```typescript
import { findAdapters } from './adapters/registry.js';

const adapters = findAdapters('hr', 'new-employee-joins');
// Returns: [EmployeeOnboardingAdapter, ...]
```

If no adapters are registered for a `(system, event)` pair, the handler still returns `202`. This allows webhook ingestion to proceed independently of adapter availability.

### Adding a New System

To add webhooks from a new system (e.g., recruitment):

1. **Define the secret** in `.env`:
   ```bash
   RECRUITMENT_WEBHOOK_SECRET=your-recruitment-secret-key
   ```

2. **Register adapters** in `src/adapters/registry.ts`:
   ```typescript
   registerAdapter('recruitment', 'candidate-applied', CandidateAppliedAdapter);
   ```

3. **Send webhooks** from your upstream system:
   ```
   POST https://your-bridgekit-url/webhooks/recruitment/candidate-applied
   ```
   Include headers:
   - `x-zip-signature`: HMAC-SHA256 hex signature (if HMAC_VERIFY=true)
   - `content-type: application/json`

## Configuration

### Environment Variables

```bash
# Enable HMAC signature validation (default: true)
HMAC_VERIFY=true|false

# Per-system webhook secrets
HR_WEBHOOK_SECRET=<your-secret>
RECRUITMENT_WEBHOOK_SECRET=<your-secret>
# ... (add more as needed)

# Server
PORT=3000
NODE_ENV=development|production|test

# Shipping (sending logs to Core)
SHIPPING_URL=http://localhost:9000/rpc
SHIPPING_SECRET=<your-core-secret>
SHIPPING_INTERVAL_MS=60000

# Cleanup (retention policy)
RETENTION_DAYS_SHIPPED=7
RETENTION_DAYS_UNSHIPPED=30
```

## Database Schema

Events are logged to SQLite in the `triggers` table:

```
triggers (
  id TEXT PRIMARY KEY,
  source_system TEXT,          -- e.g., 'hr', 'recruitment'
  event_type TEXT,             -- e.g., 'new-employee-joins'
  source_id TEXT,              -- CloudEvents id (for dedup)
  raw_payload JSON,            -- Full CloudEvents payload
  status TEXT,                 -- 'pending', 'shipped', etc.
  created_at TIMESTAMP,
  logged_to_core_at TIMESTAMP
)
```

## Testing Local Webhooks

Use `curl` to test webhook ingestion in development and production-like environments.

### Quick Start: Without Signature Validation

**Start the server:**
```bash
HMAC_VERIFY=false npm run dev
```

**In another terminal, send an unsigned test webhook:**
```bash
curl -X POST http://localhost:3000/webhooks/hr/new-employee-joins \
  -H "Content-Type: application/json" \
  -d '{"specversion":"1.0","type":"com.example.hr.employee.joined","source":"https://example.com/hr","id":"test-event-123","data":{"employeeId":"emp123"}}'
```

### Manual Testing: Without Signature Validation

```bash
# Start server with HMAC verification disabled (development mode)
HMAC_VERIFY=false npm run dev

# In another terminal, send a test webhook
curl -X POST http://localhost:3000/webhooks/hr/new-employee-joins \
  -H "Content-Type: application/json" \
  -d '{
    "specversion": "1.0",
    "type": "com.example.hr.employee.joined",
    "source": "https://example.com/hr",
    "id": "test-event-123",
    "data": {"employeeId": "emp123"}
  }'
```

**Expected response:** `202 Accepted` with no body.

### Manual Testing: With Signature Validation

Generate a valid HMAC-SHA256 signature (hex-encoded) over the **raw request body**:

```bash
SERVER_URL="http://localhost:3000"
WEBHOOK_SECRET="test-webhook-secret-12345"
PAYLOAD='{"specversion":"1.0","type":"com.example.hr.employee.joined","source":"https://example.com/hr","id":"test-event-123","data":{"employeeId":"emp123"}}'
SIGNATURE=$(printf '%s' "$PAYLOAD" | openssl dgst -sha256 -hex -hmac "$WEBHOOK_SECRET" | cut -d' ' -f2)

# Send webhook with signature
curl -X POST "$SERVER_URL/webhooks/hr/new-employee-joins" \
  -H "Content-Type: application/json" \
  -H "x-zip-signature: $SIGNATURE" \
  -d "$PAYLOAD"
```

**Expected response:** `202 Accepted` with no body.

### Customizing Test Webhooks

Change the path, payload values, and server URL in the `curl` commands to test different events:

```bash
SERVER_URL=http://localhost:5000
PAYLOAD='{"specversion":"1.0","type":"com.example.recruitment.candidate.applied","source":"https://example.com/recruitment","id":"candidate-applied-123","data":{"candidateId":"candidate123"}}'

curl -X POST "$SERVER_URL/webhooks/recruitment/candidate-applied" \
  -H "Content-Type: application/json" \
  -d "$PAYLOAD"
```

### Verifying Webhook Ingestion

After sending a test webhook, check the SQLite database to confirm it was logged:

```bash
./scripts/query-buffer.sh

# In the SQLite shell, run:
SELECT id, source_system, event_type, created_at FROM triggers ORDER BY created_at DESC LIMIT 5;
```

You should see your test webhook(s) in the results.

## Troubleshooting

### "Webhook secret not configured for system"

**Cause:** You're sending a webhook to a system that doesn't have a secret defined.

**Solution:** Add the secret to `.env`:
```bash
<SYSTEM>_WEBHOOK_SECRET=your-secret-key
```

Replace `<SYSTEM>` with the system name in uppercase (e.g., `RECRUITMENT_WEBHOOK_SECRET`).

### "Invalid signature"

**Cause:** The HMAC-SHA256 signature doesn't match the payload.

**Solution:**
- Verify the secret is correct
- Ensure the signature is computed over the **raw request body** (not pretty-printed JSON)
- Check the signature format is **hex-encoded**

### "Invalid CloudEvents payload"

**Cause:** The request body doesn't match the CloudEvents v1.0 schema.

**Solution:**
- Include required fields: `specversion`, `type`, `source`, `id`
- Ensure `specversion` is exactly `"1.0"`
- Validate using a [CloudEvents validator](https://cloudevents.io/)

### No adapters running for my event

**Cause:** No adapters are registered for the `(system, event)` combination.

**Solution:**
- Register adapters in `src/adapters/registry.ts`
- Or monitor the logs and add adapters as needed (the webhook is still stored and can be replayed)

## References

- [CloudEvents Specification](https://cloudevents.io/)
- Adapter Registry: [`src/adapters/registry.ts`](/src/adapters/registry.ts)
- Handler Implementation: [`src/webhooks/handler.ts`](/src/webhooks/handler.ts)
- Environment Configuration: [`src/env.ts`](/src/env.ts)
