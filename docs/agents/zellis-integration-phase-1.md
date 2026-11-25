# HR Webhook Implementation Guide

Implement HR ingestion through the existing public webhook seam:

```text
POST /webhooks/hr/:event
```

Use the canonical route family rather than event-specific Fastify registrations.

## Required behavior

1. Parse and validate the CloudEvents v1.0 payload with Zod.
2. Verify `x-zip-signature` when `HMAC_VERIFY=true`.
3. Deduplicate by `(source_system, source_id)`.
4. Persist the Trigger to the configured APP Database.
5. Return `202 Accepted` without running Adapters or contacting destination systems.
6. Let the Bree processing worker claim the Trigger, record Actions and Results, and deliver to targets.

## Environment

- `APP_DB_CONNECTION`: authoritative SQLite APP Database path.
- `HR_WEBHOOK_SECRET`: required when HMAC verification is enabled.
- `HMAC_VERIFY`: `true` or `false`.
- `PROCESSING_INTERVAL_MS`: asynchronous Trigger processing interval.
- `RETENTION_DAYS`: authoritative APP record retention.

## Database

The `triggers` table stores immutable source payloads and processing state. Actions and Results are separate durable records keyed by `(transaction_id, action_index)`. Legacy Core shipping metadata is removed by migration 12; no external ledger is backfilled.

## Tests

Test public behavior:

- valid CloudEvent is accepted and durably persisted;
- invalid signature or payload is rejected;
- duplicate source event is deduplicated;
- asynchronous processing creates complete local Action and Result records;
- no HTTP action-management route is registered.

Use:

```bash
MOCK_OUTBOUND=true npx vitest run src/server.test.ts src/__tests__/integration.test.ts
npm run type-check
npm run lint
```
