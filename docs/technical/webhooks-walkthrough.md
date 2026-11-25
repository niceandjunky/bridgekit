# Technical Walkthrough: HR Webhook to Learning

> **Audience:** Engineers tracing the implemented HR-to-Learning flow through public boundaries.

This walkthrough follows the implemented `hr/new-employee-joins` flow from Fastify ingestion through Learning delivery. The related business description is [here](../business/webhooks.md).

## 1. Validate the payload

`PayloadValidator` exports a `validate` method and returns a parsed CloudEvent object or throws `ValidationError`:

```typescript
import { PayloadValidator } from './src/webhooks/payload-validator.js';

const validator = new PayloadValidator();
const event = validator.validate({
  specversion: '1.0',
  type: 'com.example.hr.employee.joined',
  source: 'https://hr.example.com',
  id: 'emp-join-123',
  data: {
    employeeId: 'EMP-12345',
    firstName: 'Jane',
    lastName: 'Doe',
    email: 'jane.doe@example.com',
  },
});
```

`event.id` is the deduplication source ID. Event-specific employee fields are validated later by the registered Adapter's `prepare` method.

## 2. Verify HMAC

The webhook path exports `validateHMACSignature(payload, signature, secret)`. The handler enables it according to `HMAC_VERIFY`.

```typescript
import { validateHMACSignature } from './src/webhooks/hmac.js';

const valid = validateHMACSignature(
  JSON.stringify(event),
  signatureFromHeader,
  process.env.HR_WEBHOOK_SECRET ?? '',
);
```

The current runtime contains one configured secret, `HR_WEBHOOK_SECRET`. The HTTP orchestrator signs the parsed-body serialization produced by `JSON.stringify(req.body)`.

## 3. Deduplicate and persist the Trigger

The production `WebhookHandler` constructor receives an `AppPersistence` implementation plus configuration and its three focused collaborators:

```typescript
const handler = new WebhookHandler(
  database,
  {
    webhookSecrets: { hr: process.env.HR_WEBHOOK_SECRET ?? '' },
    hmacVerify: true,
  },
  new PayloadValidator(),
  new DeduplicationEngine(),
  new TARLogger(),
);
```

Calling `handleWebhook`:

```typescript
const result = await handler.handleWebhook(
  'hr',
  'new-employee-joins',
  event,
  JSON.stringify(event),
  signatureFromHeader,
);
```

returns:

```json
{
  "transactionId": "<generated UUID>",
  "statusCode": 202
}
```

A duplicate instead uses `"transactionId": "duplicate"`. `RequestOrchestrator` turns those results into the HTTP response body. Invalid input, secret, or signature throws `ValidationError`; persistence errors throw `TriggerLogError`.

## 4. Atomically prepare the Action set

The registered Adapter is `HrNewEmployeeJoinsToLearningAdapter`, exported from its source module and discoverable through `findAdapters`.

```typescript
import { findAdapters } from './src/adapters/registry.js';

const matches = findAdapters('hr', 'new-employee-joins');
// [{ adapter: HrNewEmployeeJoinsToLearningAdapter, actionIndex: 0 }]
```

The Trigger Processing worker constructs `TriggerProcessor` with an `AppPersistence` database and `AppClient`:

```typescript
const processor = new TriggerProcessor(database, {
  appClient: new AppDatabaseClient(database),
});

const processedCount = await processor.processPending();
```

For a matching Adapter, the processor:

1. parses the stored Trigger payload;
2. calls `adapter.prepare(trigger, context)`;
3. resolves an optional manager Learning mapping when `managerId` is present;
4. calls `adapter.transform(trigger, prepared, context)`;
5. atomically writes the complete Action set and marks the Trigger `processed`.

The transformed operation is a real Learning create:

```typescript
{
  operation: 'createEmployee',
  payload: {
    employeeId: 'EMP-12345',
    firstName: 'Jane',
    lastName: 'Doe',
    email: 'jane.doe@example.com'
  },
  mappingIntent: {
    entityId: 'entity-employee',
    internalId: 'EMP-12345',
    targetSystem: 'learning'
  }
}
```

If `findAdapters` returns an empty array, the transaction still marks the Trigger `processed` and writes zero Actions.

## 5. Deliver independently

Action Delivery is constructed with the database and `AppClient`. Real workers inject `HttpLearningClient` when credentials are configured:

```typescript
const delivery = new ActionDelivery(database, {
  appClient: new AppDatabaseClient(database),
  learningClient: new HttpLearningClient({
    baseUrl: 'https://learning.example.com/api',
    token: process.env.LEARNING_API_TOKEN ?? '',
  }),
});

const completedAttempts = await delivery.processPending();
```

For `createEmployee`, the HTTP client sends:

```text
POST <LEARNING_API_URL>/employees
Authorization: Bearer <LEARNING_API_TOKEN>
Idempotency-Key: <transactionId>#<actionIndex>
Content-Type: application/json
```

A successful `2xx` response with an `id` supplies the external ID for the mapping intent. The delivery stage persists that mapping and records a current Result plus append-only attempt history.

For `employee-updated`, `HttpLearningClient.updateEmployee` sends `PATCH <LEARNING_API_URL>/employees/<mapped-id>`.

## 6. Understand retry ownership

Trigger Processing and Action Delivery do not share attempts:

```text
TRIGGER_PROCESSING_MAX_ATTEMPTS -> Trigger.status = pending | processing | processed | failed
ACTION_DELIVERY_MAX_ATTEMPTS     -> Action.status  = PENDING | PROCESSING | SUCCESS | FAILED
```

Action Results use `SUCCESS`, `FAILED`, or `RETRY_PENDING`.

- Missing mapping and invalid transformation data are terminal Trigger Processing failures.
- Unavailable mapping storage is retryable during processing or mapping persistence.
- Learning `4xx` is terminal; `5xx` is retryable.
- An ambiguous delivery is retryable and reuses the stable idempotency key.
- A post-delivery mapping retry never calls Learning again.

Both workers run at `PROCESSING_INTERVAL_MS`; there is no backoff policy in the current runtime.

## 7. Observe the state

Typical successful create state:

```text
Trigger: pending -> processing -> processed
Action:  PENDING -> PROCESSING -> SUCCESS
Result:  SUCCESS with Learning HTTP status and response body
```

The Trigger can already be `processed` while the Action remains `PENDING` or fails later. That separation is intentional.

## References

- [Server routes](../../src/server.ts)
- [Webhook handler](../../src/webhooks/handler.ts)
- [Request orchestrator](../../src/webhooks/request-orchestrator.ts)
- [Adapter registry](../../src/adapters/registry.ts)
- [HR create Adapter](../../src/adapters/hr-new-employee-joins-to-learning.adapter.ts)
- [Trigger processor](../../src/webhooks/trigger-processor.ts)
- [Action delivery](../../src/webhooks/action-delivery.ts)
- [Learning client](../../src/targets/learning-client.ts)
- [Environment configuration](../../src/env.ts)
