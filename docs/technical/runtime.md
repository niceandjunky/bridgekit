# Bridgekit Runtime

## Startup

`npm start` runs the compiled server. Environment and system configuration are validated before the APP Database is opened and migrated. APP Database initialization failure stops startup.

Bootstrap validates the system registry and sync policies, attempts configured external system initialization, and starts Bree. Current external HR and Learning initializers are not registered, so those systems are reported unavailable without preventing the APP runtime from starting.

`APP_DB_DRIVER=sqlite` is the only Current APP Database driver. `postgres`, `mysql`, and `mariadb` are Planned and rejected before any connection or migration attempt. Higher-level code uses `AppPersistence`; SQLite driver construction and migrations remain inside the database implementation.

## Current workers

Bootstrap schedules:

- `processing-worker` every `PROCESSING_INTERVAL_MS`;
- `action-delivery-worker` every `PROCESSING_INTERVAL_MS`;
- `cleanup-worker` every `CLEANUP_INTERVAL_MS`.

There is no Current polling, reconciliation, Core shipping, or delivery-replay worker.

## HTTP routes

Fastify registers only:

- `GET /health`
- `POST /webhooks/:system/:event`

The webhook route validates the CloudEvent, verifies HMAC when enabled, checks one-hour deduplication, records a pending Trigger, and returns `202`.

## Trigger Processing

The processing worker claims pending or stale Triggers. For every matching registered Adapter, it runs `prepare`, then deterministic `transform`, and atomically writes the complete Action set. No matching Adapters is a successful zero-Action result.

Retry policy:

- cap: `TRIGGER_PROCESSING_MAX_ATTEMPTS`, default `5`;
- schedule: fixed `PROCESSING_INTERVAL_MS`, default `10000`;
- retryable: unavailable mapping database and unexpected internal failures;
- terminal: malformed input, transformation errors, and explicit non-retryable AppClient errors.

Terminal and exhausted failures mark the Trigger `failed`.

## Action Delivery

The action-delivery worker claims durable Actions independently. It records each attempt and the current Result, calls the configured target client, and applies an independent `ACTION_DELIVERY_MAX_ATTEMPTS` cap.

- Successful target responses complete the Action.
- HTTP 4xx responses are terminal.
- HTTP 5xx responses are retryable.
- Ambiguous network/interruption outcomes are retryable with the Action's stable idempotency key.
- Retryable mapping persistence after a successful target create does not redeliver the external operation.

The worker currently uses the same fixed `PROCESSING_INTERVAL_MS` schedule as Trigger Processing. Retry caps are stage-specific; counters are not shared.

## Offline outbound mode

After the Action is durable, `MOCK_OUTBOUND=true` short-circuits the external Learning call and records a simulated `200 OK`-style successful Result. It does not bypass validation, Action construction, mapping behavior, or persistence.

## Cleanup

`RETENTION_DAYS` defaults to `30`. Cleanup deletes expired Results, Action delivery attempts, Actions, and then Triggers in a transaction. Retention applies to the authoritative APP history without a shipping acknowledgement dependency.

## Shutdown

On `SIGINT` or `SIGTERM`, Bridgekit closes Fastify, stops Bree, and closes the APP Database. Startup and cleanup failures are surfaced explicitly.
