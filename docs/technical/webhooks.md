# Webhook Runtime Contract

> **Audience:** Integrators, engineers, and operators implementing or debugging webhook ingestion.
>
> This document owns the Current HTTP contract, webhook validation, HMAC
behavior, deduplication, responses, and troubleshooting. Worker ownership is
documented in the [runtime guide](./runtime.md); use the
[read-only query guide](./database-queries.md) for persisted diagnosis and the
[Sync CLI reference](./cli-commands.md) when the issue belongs to a registered
Sync lifecycle rather than webhook ingestion.

For the Client Project recipe for adding an Event, schema, transform, and
delivery contribution, use the generated
[Webhook extension guide](../client-project/common/docs/technical/webhooks.md).

## HTTP surface

Current routes:

```text
GET  /health
POST /webhooks/:system/:event
```

There is no `PUT /actions/:id/status` route or other action-management API.

The webhook body limit is 1 MiB. `FastifyBreeRuntimeHost` serializes Fastify's
parsed JSON body with `JSON.stringify(request.body)` and passes that `rawBody`
through `RequestOrchestrator` for HMAC verification. Clients therefore need to
sign the same serialization, not an unrelated pretty-printed representation.

## Acceptance versus integration support

The generic route accepts a valid CloudEvent for arbitrary path values. That does not register an integration.

Current Adapter registrations:

| Source | Event | Target operation |
| --- | --- | --- |
| `hr` | `new-employee-joins` | Learning `learning.createEmployee` |
| `hr` | `employee-updated` | Learning `learning.updateEmployee` |

An accepted Trigger with no matching Adapter is processed successfully with zero Actions. CMS, recruitment, CRM, booking, polling, reconciliation, and generic per-system webhooks are not Current integrations.

## CloudEvent validation

Required fields:

- `specversion`: exactly `1.0`
- `type`: non-empty string
- `source`: non-empty string
- `id`: non-empty string

Optional fields in the validator include `time`, `datacontenttype`, `dataschema`, `subject`, and `data`. The route event parameter must be non-empty. Adapter-specific Zod schemas enforce the data needed for registered flows.

Example:

```json
{
  "specversion": "1.0",
  "type": "com.example.hr.employee.joined",
  "source": "https://hr.example.com",
  "id": "event-123",
  "data": {
    "id": 12345,
    "employeeId": "EMP-12345",
    "firstName": "Jane",
    "lastName": "Doe",
    "email": "jane.doe@example.com"
  }
}
```

For the registered `employee-updated` flow, `data` requires:

- `id`: the HR-generated positive-integer System Record ID;
- `employeeId`: an optional business Employee Identity Field, normalized for storage and Learning transfer;
- at least one changed field among `firstName`, `lastName`, `email`, `department`, `startDate`, or `managerId`.

`employeeId` is not used to address HR or Learning records. `firstName`, `lastName`, `department`, and `startDate` must be non-empty strings. `email` must be a valid email address. `managerId` is the HR manager's positive-integer System Record ID. The employee mapping and any supplied manager mapping must already exist for successful preparation. During upgrades, `managerEmployeeId` may supply only the legacy mapping correlation needed to rekey a manager onto `managerId`; it is not a transfer or mapping key after rekeying. New-employee delivery uses the HR System Record ID as the source mapping key and the Learning delivery result as the Learning mapping key.

## HMAC behavior

When `HMAC_VERIFY=true`:

- only `HR_WEBHOOK_SECRET` is configured as the current `hr` secret;
- `x-zip-signature` is an HMAC-SHA256 hex digest;
- comparison is timing-safe;
- a missing secret, missing signature, or invalid signature produces HTTP `400`;
- comma-separated multi-secret rotation is not supported.

When `HMAC_VERIFY=false`, signature verification is skipped.

Generate a signature for the exact compact JSON sent to the server:

```bash
PAYLOAD='{"specversion":"1.0","type":"com.example.hr.employee.joined","source":"https://hr.example.com","id":"event-123","data":{"id":12345,"employeeId":"EMP-12345","firstName":"Jane","lastName":"Doe","email":"jane.doe@example.com"}}'
SIGNATURE=$(printf '%s' "$PAYLOAD" | openssl dgst -sha256 -hex -hmac "$HR_WEBHOOK_SECRET" | cut -d' ' -f2)

curl -X POST http://localhost:3000/webhooks/hr/new-employee-joins \
  -H 'Content-Type: application/json' \
  -H "x-zip-signature: $SIGNATURE" \
  -d "$PAYLOAD"
```

## Deduplication

Deduplication uses:

- source system path parameter;
- CloudEvent `id`;
- a fixed one-hour cache window.

`WebhookAcceptor` exposes the runtime Webhook Acceptance boundary and delegates
the atomic decision to Engine TAR.

The cache key is `(system, id)`, not `(event, id)`. A duplicate within the
window returns `202` and is not persisted as another Trigger.

If identical deliveries race, Engine TAR atomically claims the cache row and
only one request inserts a Trigger. The concurrent loser is classified as a
duplicate and receives the same idempotent `202` result. A delivery with the
same `(system, id)` can be accepted again after the one-hour cache window
expires.

Trigger insertion and cache recording are one APP Database transaction. Engine
TAR claims deduplication evidence and inserts the Trigger in the single
acceptance operation, without a separate preliminary duplicate check. The
acceptor creates the Trigger ID and returns `ACCEPTED` with that ID or
`DUPLICATE`. If the cache write or Trigger insert fails, the acceptor normalizes
the failure, HTTP ingestion returns `500`, and the transaction rolls back,
leaving neither an accepted Trigger nor deduplication evidence. The caller can
safely retry.

## Response contract

| Scenario | Response |
| --- | --- |
| Valid, new CloudEvent persisted | `202` with `{ "accepted": true, "transactionId": "<uuid>" }` |
| Duplicate within one hour | `202` with `{ "accepted": true, "isDuplicate": true }` |
| Invalid CloudEvent, event, secret, or signature | `400` with `{ "error": "..." }` |
| Trigger persistence, cache write failure, or unexpected server failure | `500` with an error object |
| Fastify rejects an oversized body | Fastify's `413` response |

## Ingestion lifecycle

1. `RequestOrchestrator` extracts `system`, `event`, body, and `x-zip-signature`.
2. `PayloadValidator` validates the CloudEvent and event string.
3. `WebhookHandler` verifies HMAC and calls the single `WebhookAcceptor` operation.
4. Engine TAR atomically writes the deduplication evidence and pending Trigger to the APP Database.
5. `WebhookAcceptor` returns `ACCEPTED` or `DUPLICATE`; `RequestOrchestrator` translates either outcome to the corresponding `202` response.
6. The [runtime worker lifecycle](./runtime.md#worker-lifecycle) atomically creates the matching Actions, or none, and independently delivers durable Actions.

The `202` response confirms durable Trigger acceptance before any processing
or external delivery outcome. It is not a successful delivery response and it
is not a Sync Run acceptance response.

## Webhook configuration

| Variable | Current default | Notes |
| --- | --- | --- |
| `HMAC_VERIFY` | `true` | `true` or `false` |
| `HR_WEBHOOK_SECRET` | none | Required by configuration when verification is enabled |

Worker scheduling, retry caps, retention, and outbound mock mode are owned by the [runtime configuration](./runtime.md#configuration).

## Manual testing without HMAC

Start with:

```bash
HMAC_VERIFY=false npm run dev
```

Then send:

```bash
curl -i -X POST http://localhost:3000/webhooks/hr/new-employee-joins \
  -H 'Content-Type: application/json' \
  -d '{"specversion":"1.0","type":"com.example.hr.employee.joined","source":"https://hr.example.com","id":"manual-123","data":{"id":12345,"employeeId":"EMP-12345","firstName":"Jane","lastName":"Doe","email":"jane.doe@example.com"}}'
```

After the workers run:

```sql
SELECT id, source_system, event_type, status, processing_attempts
FROM triggers
ORDER BY created_at DESC
LIMIT 5;

SELECT id, transaction_id, target_system, operation, status, delivery_attempts
FROM actions
ORDER BY created_at DESC
LIMIT 5;
```

## Troubleshooting

- `400 "Invalid CloudEvents payload"`: fix the envelope or adapter-required `data`.
- `400 "Invalid signature"`: sign the serialized JSON with the exact current `HR_WEBHOOK_SECRET`.
- `400 "Webhook secret not configured for system"`: non-`hr` HMAC ingestion is not configured, or `HR_WEBHOOK_SECRET` is missing.
- Trigger `failed`: inspect `processing_error` and Trigger Processing attempts.
- Action `FAILED`: inspect the current Result and `action_delivery_attempts`.
- Employee update failed during preparation: confirm the APP mapping exists for the employee and any manager reference.
- A valid request returned `202` but no destination effect is visible: inspect
  the accepted Trigger, resulting Actions, and current Results with the
  [read-only TAR queries](./database-queries.md#tar-lifecycle).
- A schedule or Bootstrap operation failed: that is not a webhook failure.
  Use `sync schedule inspect` or `sync bootstrap status` from the
  [CLI reference](./cli-commands.md) and continue with
  [runtime recovery guidance](./runtime.md#operating-sync).

See [the implementation walkthrough](./webhooks-walkthrough.md) and [runtime ownership](./runtime.md).
