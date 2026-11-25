# Webhook Ingestion: HR New Employee

## Current scenario

When a new employee joins HR, the registered Current integration prepares a Learning employee-creation Action. No CMS integration is registered.

## Request

HR sends:

```http
POST /webhooks/hr/new-employee-joins
Content-Type: application/json
x-zip-signature: <hex HMAC-SHA256>
```

Example CloudEvent:

```json
{
  "specversion": "1.0",
  "type": "com.example.hr.employee.joined",
  "source": "https://hr.example.com",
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

## What Bridgekit does

1. Validates the CloudEvents envelope.
2. When `HMAC_VERIFY=true`, verifies the `x-zip-signature` as an HMAC-SHA256 hex digest using `HR_WEBHOOK_SECRET`.
3. Deduplicates by `(system, CloudEvents id)` for one hour.
4. Persists a pending Trigger in the APP Database.
5. Returns `202 Accepted`.
6. Trigger Processing later creates the Learning Action atomically.
7. Action Delivery calls Learning and records the Result independently.

The response body for a new event contains `accepted` and `transactionId`. A duplicate contains `accepted: true` and `isDuplicate: true`. Duplicates do not create another Trigger.

For a valid request to an unregistered event or source, the HTTP route still returns `202`; Trigger Processing then succeeds with zero Actions. This is route acceptance, not a registered business flow.

## Employee update flow

`POST /webhooks/hr/employee-updated` is the second registered Current flow. It requires an existing HR-employee-to-Learning mapping so Trigger Processing can address the correct Learning record. It creates one Learning update Action.

## Retry behavior

Trigger Processing and Action Delivery have independent configured caps. Defaults:

- `TRIGGER_PROCESSING_MAX_ATTEMPTS=5`
- `ACTION_DELIVERY_MAX_ATTEMPTS=5`

Both workers run on the fixed `PROCESSING_INTERVAL_MS` schedule, currently `10000` milliseconds by default. A terminal validation or target error is not retried. Retryable destination and ambiguous network failures can be retried; ambiguous delivery reuses a stable idempotency key. If Learning accepts an employee creation but mapping persistence fails, Bridgekit retries only the mapping write and does not redeliver the external create.

## Operational checks

Inspect the APP Database when Jane does not appear in Learning:

```sql
SELECT id, source_system, event_type, status, processing_attempts, processing_error
FROM triggers
ORDER BY created_at DESC
LIMIT 10;

SELECT id, transaction_id, target_system, operation, status, delivery_attempts
FROM actions
ORDER BY created_at DESC
LIMIT 10;
```

Verify:

- `HR_WEBHOOK_SECRET` and `HMAC_VERIFY`;
- the route and event are spelled exactly;
- the Action exists and identify its status;
- required employee mapping exists for update events;
- `LEARNING_API_URL` and `LEARNING_API_TOKEN` are configured in real outbound mode.

For the exact HTTP contract and configuration, see [the technical webhook guide](../technical/webhooks.md).
