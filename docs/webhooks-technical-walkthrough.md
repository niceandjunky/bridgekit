# Technical Walkthrough: Webhook Ingestion with Code

This document provides a detailed technical walkthrough of the same `new-employee-joins` scenario with TypeScript code examples. For the business-focused version, see [webhooks-example.md](./webhooks-example.md).

## Scenario

HR system sends a webhook to `/webhooks/hr/new-employee-joins`:

```json
{
  "specversion": "1.0",
  "type": "com.example.hr.employee.joined",
  "source": "https://zellis.example.com/hr",
  "id": "emp-join-550e8400-e29b-41d4",
  "time": "2026-11-22T14:30:00Z",
  "data": {
    "employeeId": "EMP-12345",
    "firstName": "Jane",
    "lastName": "Doe",
    "email": "jane.doe@example.com",
    "department": "Engineering",
    "startDate": "2026-11-22"
  }
}
```

This should:
1. Validate the CloudEvents format
2. Verify the HMAC-SHA256 signature
3. Check for duplicates
4. Log to SQLite
5. Trigger Learning and CMS adapters

## Component: PayloadValidator

Validates incoming webhooks against the CloudEvents v1.0 schema.

```typescript
import { PayloadValidator } from './webhooks/payload-validator.js';
import { CloudEventsSchema } from './types/index.js';

// Initialize validator
const validator = new PayloadValidator();

// Raw request body
const rawBody = JSON.stringify({
  specversion: '1.0',
  type: 'com.example.hr.employee.joined',
  source: 'https://zellis.example.com/hr',
  id: 'emp-join-550e8400-e29b-41d4',
  time: '2026-11-22T14:30:00Z',
  data: {
    employeeId: 'EMP-12345',
    firstName: 'Jane',
    lastName: 'Doe',
    email: 'jane.doe@example.com',
    department: 'Engineering',
    startDate: '2026-11-22'
  }
});

try {
  // Validate returns parsed CloudEvents object
  const cloudEvent = validator.validate(rawBody);
  
  console.log('✓ Valid CloudEvents');
  console.log(`  specversion: ${cloudEvent.specversion}`);
  console.log(`  type: ${cloudEvent.type}`);
  console.log(`  source: ${cloudEvent.source}`);
  console.log(`  id: ${cloudEvent.id}`);
  console.log(`  data.employeeId: ${cloudEvent.data.employeeId}`);
  
} catch (error) {
  console.error('✗ Validation failed:', error.message);
  // Return 400 Bad Request to caller
}
```

**Output:**
```
✓ Valid CloudEvents
  specversion: 1.0
  type: com.example.hr.employee.joined
  source: https://zellis.example.com/hr
  id: emp-join-550e8400-e29b-41d4
  data.employeeId: EMP-12345
```

## Component: PayloadValidator (Signature Verification)

Verifies HMAC-SHA256 signature using the HR system's secret.

```typescript
import { PayloadValidator } from './webhooks/payload-validator.js';

const validator = new PayloadValidator();

// Raw request body (exactly as received)
const rawBody = '{"specversion":"1.0","type":"com.example.hr.employee.joined",...}';

// HMAC-SHA256 signature from x-zip-signature header
const signature = 'a1b2c3d4e5f6g7h8i9j0k1l2m3n4o5p6q7r8s9t0u1v2w3x4y5z6';

// Secret from environment (e.g., HR_WEBHOOK_SECRET)
const secret = process.env.HR_WEBHOOK_SECRET;

try {
  // Verify checks signature against raw body and secret
  validator.verifySignature(rawBody, signature, secret);
  
  console.log('✓ Signature valid');
  
} catch (error) {
  console.error('✗ Signature verification failed:', error.message);
  // Return 401 Unauthorized to caller
}
```

**Output:**
```
✓ Signature valid
```

**Note:** If `HMAC_VERIFY=false` (development mode), signature verification is skipped.

## Component: DeduplicationEngine

Prevents duplicate processing using `(source_system, source_id)` as the unique key.

```typescript
import { DeduplicationEngine } from './webhooks/deduplication-engine.js';
import Database from 'better-sqlite3';

// Initialize with SQLite database
const db = new Database('./data/bridgekit.db');
const dedup = new DeduplicationEngine(db);

const sourceSystem = 'hr';
const sourceId = 'emp-join-550e8400-e29b-41d4'; // from CloudEvents.id

// First webhook arrives
const result1 = dedup.check(sourceSystem, sourceId);

if (!result1.isDuplicate) {
  console.log('✓ First occurrence of this event');
  console.log(`  Source system: ${sourceSystem}`);
  console.log(`  Source ID: ${sourceId}`);
  console.log(`  Dedup window: 5 minutes`);
}

// Same webhook arrives again (within 5 minutes)
const result2 = dedup.check(sourceSystem, sourceId);

if (result2.isDuplicate) {
  console.log('✓ Duplicate detected');
  console.log(`  Last seen: ${result2.lastSeenAt}`);
  console.log(`  Action: Ignore and return 202 (no duplicate log)`);
}
```

**Output (First Call):**
```
✓ First occurrence of this event
  Source system: hr
  Source ID: emp-join-550e8400-e29b-41d4
  Dedup window: 5 minutes
```

**Output (Second Call within window):**
```
✓ Duplicate detected
  Last seen: 2026-11-22T14:30:05.000Z
  Action: Ignore and return 202 (no duplicate log)
```

## Component: TARLogger

Logs Triggers to SQLite following the **Trigger-Action-Result (TAR)** pattern.

```typescript
import { TARLogger } from './webhooks/tar-logger.js';
import Database from 'better-sqlite3';

// Initialize
const db = new Database('./data/bridgekit.db');
const tarLogger = new TARLogger(db);

// Step 1: Log the TRIGGER (incoming webhook)
const trigger = {
  sourceSystem: 'hr',
  eventType: 'new-employee-joins',
  sourceId: 'emp-join-550e8400-e29b-41d4',
  rawPayload: {
    specversion: '1.0',
    type: 'com.example.hr.employee.joined',
    source: 'https://zellis.example.com/hr',
    id: 'emp-join-550e8400-e29b-41d4',
    time: '2026-11-22T14:30:00Z',
    data: {
      employeeId: 'EMP-12345',
      firstName: 'Jane',
      lastName: 'Doe',
      email: 'jane.doe@example.com',
      department: 'Engineering',
      startDate: '2026-11-22'
    }
  }
};

const triggerId = tarLogger.logTrigger(trigger);
console.log(`✓ Trigger logged: ${triggerId}`);
console.log(`  Status: pending`);
console.log(`  Created at: 2026-11-22T14:30:00.100Z`);

// Step 2: Log an ACTION (Learning adapter begins)
const action1 = {
  triggerId,
  adapter: 'LearningAdapter',
  eventType: 'new-employee-joins',
  systemName: 'learning',
  payload: {
    employeeId: 'EMP-12345',
    firstName: 'Jane',
    lastName: 'Doe',
    email: 'jane.doe@example.com'
  }
};

tarLogger.logAction(action1);
console.log(`✓ Action logged: Learning adapter started`);

// Step 3: Log RESULT (Learning adapter completes)
const result1 = {
  triggerId,
  adapter: 'LearningAdapter',
  status: 'success',
  externalSystemId: 'L-12345', // Learner ID in Learning system
  resultPayload: {
    learnerId: 'L-12345',
    email: 'jane.doe@example.com',
    status: 'active'
  }
};

tarLogger.logResult(result1);
console.log(`✓ Result logged: Learning adapter completed`);
console.log(`  External ID: L-12345`);
console.log(`  Status: success`);

// Step 4: Log ACTION & RESULT (CMS adapter)
const action2 = {
  triggerId,
  adapter: 'CmsAdapter',
  eventType: 'new-employee-joins',
  systemName: 'cms',
  payload: { employeeId: 'EMP-12345', firstName: 'Jane', lastName: 'Doe' }
};

tarLogger.logAction(action2);

const result2 = {
  triggerId,
  adapter: 'CmsAdapter',
  status: 'success',
  externalSystemId: 'E-12345', // Employee ID in CMS
  resultPayload: {
    employeeId: 'E-12345',
    name: 'Jane Doe',
    department: 'Engineering',
    status: 'published'
  }
};

tarLogger.logResult(result2);
console.log(`✓ Result logged: CMS adapter completed`);
console.log(`  External ID: E-12345`);
console.log(`  Status: success`);

// Final state
console.log(`\n✓ Trigger ${triggerId} → 2 Actions → 2 Results`);
```

**SQLite State After Processing:**

| Table | Rows |
|-------|------|
| `triggers` | 1 row: `{id, source_system: 'hr', event_type: 'new-employee-joins', status: 'processed'}` |
| `actions` | 2 rows: Learning and CMS adapters started |
| `results` | 2 rows: Learning and CMS results (both success) |

## Component: WebhookHandler (Orchestrator)

Combines validation, deduplication, and logging in a single business logic method.

```typescript
import { WebhookHandler } from './webhooks/handler-new.js';
import { PayloadValidator } from './webhooks/payload-validator.js';
import { DeduplicationEngine } from './webhooks/deduplication-engine.js';
import { TARLogger } from './webhooks/tar-logger.js';
import Database from 'better-sqlite3';

// Initialize dependencies
const db = new Database('./data/bridgekit.db');
const validator = new PayloadValidator();
const dedup = new DeduplicationEngine(db);
const tarLogger = new TARLogger(db);

// Initialize handler
const handler = new WebhookHandler(validator, dedup, tarLogger);

// Incoming request
const rawBody = '{"specversion":"1.0",...}';
const sourceSystem = 'hr';
const signature = 'a1b2c3d4e5f6...';
const secret = process.env.HR_WEBHOOK_SECRET;

try {
  // Validates, deduplicates and logs the Trigger; Adapters run later in the processing worker
  const result = await handler.handleWebhook(
    sourceSystem,
    'new-employee-joins',
    JSON.parse(rawBody),
    rawBody,
    signature
  );

  console.log('✓ Webhook accepted');
  console.log(`  Transaction ID: ${result.transactionId}`);

  // Return 202 to caller immediately
  return { statusCode: result.statusCode, body: '' };

} catch (error) {
  console.error('✗ Webhook processing failed:', error.message);
  
  // Determine HTTP status based on error type
  if (error.name === 'SignatureError') {
    return { statusCode: 401, body: 'Unauthorized' };
  } else if (error.name === 'ValidationError') {
    return { statusCode: 400, body: 'Bad Request' };
  } else {
    return { statusCode: 500, body: 'Internal Server Error' };
  }
}
```

**Output (Success):**
```
✓ Webhook processed successfully
  Trigger ID: trigger-550e8400-e29b-41d4
  Status: pending
  Duplicate: false
```

## Component: RequestOrchestrator (HTTP Adapter)

Wraps WebhookHandler with Fastify request/response handling.

```typescript
import { RequestOrchestrator } from './webhooks/request-orchestrator.js';
import { WebhookHandler } from './webhooks/handler-new.js';
import Fastify from 'fastify';

const fastify = Fastify();
const webhookHandler = new WebhookHandler(...); // initialized above
const requestOrchestrator = new RequestOrchestrator(webhookHandler);

// Register Fastify route
fastify.post('/webhooks/:system/:event', async (request, reply) => {
  try {
    // RequestOrchestrator extracts Fastify context and delegates to WebhookHandler
    const result = await requestOrchestrator.handle({
      request,
      system: request.params.system,
      event: request.params.event
    });

    // Return 202 Accepted (no body)
    reply.code(202).send();

  } catch (error) {
    // RequestOrchestrator handles error details
    if (error.code === 'SIGNATURE_ERROR') {
      reply.code(401).send({ error: 'Unauthorized' });
    } else if (error.code === 'VALIDATION_ERROR') {
      reply.code(400).send({ error: 'Bad Request' });
    } else {
      reply.code(500).send({ error: 'Internal Server Error' });
    }
  }
});
```

**Incoming HTTP Request:**
```
POST /webhooks/hr/new-employee-joins HTTP/1.1
Host: bridgekit.example.com
Content-Type: application/json
x-zip-signature: a1b2c3d4e5f6...

{"specversion":"1.0",...}
```

**HTTP Response (202):**
```
HTTP/1.1 202 Accepted
Content-Length: 0
```

The HR system gets an immediate response and doesn't wait for downstream processing.

## Component: Adapter Registry & Dispatching

After WebhookHandler completes, background workers dispatch the Trigger to registered adapters.

```typescript
import { findAdapters } from './adapters/registry.js';

// Look up adapters for (system, event)
const sourceSystem = 'hr';
const eventType = 'new-employee-joins';

const adapters = findAdapters(sourceSystem, eventType);

console.log(`Found ${adapters.length} adapter(s) for ${sourceSystem}/${eventType}:`);

for (const AdapterClass of adapters) {
  console.log(`  - ${AdapterClass.name}`);
}

// Output:
// Found 2 adapter(s) for hr/new-employee-joins:
//   - LearningAdapter
//   - CmsAdapter
```

### LearningAdapter

Receives the Trigger and creates a learner record in the Learning system.

```typescript
import { LearningAdapter } from './adapters/learning.js';
import Database from 'better-sqlite3';

const db = new Database('./data/bridgekit.db');
const adapter = new LearningAdapter();

// Get the Trigger from database
const trigger = db.prepare(`
  SELECT raw_payload FROM triggers WHERE id = ?
`).get(triggerId);

try {
  // Transform Trigger data to Learning system schema
  const result = await adapter.execute({
    triggerId,
    payload: trigger.raw_payload
  });

  console.log('✓ LearningAdapter executed successfully');
  console.log(`  External ID: ${result.externalSystemId}`); // L-12345
  console.log(`  Status: ${result.status}`); // success
  
  // Log Action and Result via TARLogger
  tarLogger.logAction({
    triggerId,
    adapter: 'LearningAdapter',
    eventType: 'new-employee-joins',
    systemName: 'learning',
    payload: { ... }
  });
  
  tarLogger.logResult({
    triggerId,
    adapter: 'LearningAdapter',
    status: 'success',
    externalSystemId: result.externalSystemId,
    resultPayload: { ... }
  });

} catch (error) {
  console.error('✗ LearningAdapter failed:', error.message);
  
  // Log failed Action and Result
  tarLogger.logAction({ ... });
  tarLogger.logResult({
    triggerId,
    adapter: 'LearningAdapter',
    status: 'failed',
    errorMessage: error.message
  });
  
  // Trigger will be retried by background processor
}
```

**Output:**
```
✓ LearningAdapter executed successfully
  External ID: L-12345
  Status: success
```

### CmsAdapter

Receives the Trigger and publishes employee profile in the CMS.

```typescript
import { CmsAdapter } from './adapters/cms.js';

const adapter = new CmsAdapter();

try {
  const result = await adapter.execute({
    triggerId,
    payload: trigger.raw_payload
  });

  console.log('✓ CmsAdapter executed successfully');
  console.log(`  External ID: ${result.externalSystemId}`); // E-12345
  console.log(`  Status: ${result.status}`); // success
  
  tarLogger.logAction({ ... });
  tarLogger.logResult({
    triggerId,
    adapter: 'CmsAdapter',
    status: 'success',
    externalSystemId: result.externalSystemId,
    resultPayload: { ... }
  });

} catch (error) {
  console.error('✗ CmsAdapter failed:', error.message);
  tarLogger.logAction({ ... });
  tarLogger.logResult({
    triggerId,
    adapter: 'CmsAdapter',
    status: 'failed',
    errorMessage: error.message
  });
}
```

**Output:**
```
✓ CmsAdapter executed successfully
  External ID: E-12345
  Status: success
```

## End-to-End Trace

```typescript
// 1. HTTP Request arrives at /webhooks/hr/new-employee-joins
// 2. RequestOrchestrator extracts body, system, event
// 3. WebhookHandler.handle():
//    - PayloadValidator.validate(rawBody) → CloudEvent object
//    - PayloadValidator.verifySignature(rawBody, signature, secret) → ✓
//    - DeduplicationEngine.check('hr', 'emp-join-...') → not duplicate
//    - TARLogger.logTrigger({ ... }) → trigger-550e8400
// 4. RequestOrchestrator returns HTTP 202
// 5. HR system is done waiting

// (Background: TriggerProcessor picks up trigger)
// 6. Find adapters for ('hr', 'new-employee-joins')
//    → [LearningAdapter, CmsAdapter]
// 7. LearningAdapter.execute() → logs Action, Result
// 8. CmsAdapter.execute() → logs Action, Result
// 9. Trigger marked as 'processed'

// Final state:
// ├─ triggers: 1 row (id: trigger-550e8400, status: processed)
// ├─ actions: 2 rows (Learning, CMS)
// └─ results: 2 rows (Learning success, CMS success)
```

## References

- **Handler:** `src/webhooks/handler-new.ts`
- **Validator:** `src/webhooks/payload-validator.ts`
- **Deduplication:** `src/webhooks/deduplication-engine.ts`
- **Logging:** `src/webhooks/tar-logger.ts`
- **Orchestrator:** `src/webhooks/request-orchestrator.ts`
- **Adapters:** `src/adapters/registry.ts`, `src/adapters/learning.ts`, `src/adapters/cms.ts`
- **Configuration:** `src/env.ts`
- **Business Overview:** [webhooks-example.md](./webhooks-example.md)
