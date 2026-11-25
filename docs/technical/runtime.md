# Bridgekit Runtime

## Startup

`npm start` runs the compiled server. Configuration is loaded and validated with Zod before the APP Database is opened and migrated.

Bootstrap validates the system registry and sync policies, probes configured systems, and starts Bree. An unavailable non-APP system is reported as a warning; APP Database initialization failures stop startup.

`APP_DB_DRIVER` selects the APP Database implementation. Only `sqlite` is Current. Selecting `postgres`, `mysql`, or `mariadb` is a configuration error and occurs before any driver opens a connection or runs migrations. Migrations are therefore tied to the selected driver and never run against an unselected engine.

Application code consumes the `AppPersistence` boundary. `better-sqlite3` construction and SQLite migrations stay inside the database implementation; HTTP ingestion, workers, mappings, reconciliation, health checks, and retention use the boundary. `APP_DB_CONNECTION` identifies this authoritative APP Database and is distinct from HR, Learning, CRM, or other external system connection settings.

The default workers are:

- `processing-worker`, scheduled by `PROCESSING_INTERVAL_MS`;
- `action-delivery-worker`, scheduled by `PROCESSING_INTERVAL_MS`;
- `cleanup-worker`, scheduled by `CLEANUP_INTERVAL_MS`.

No separate shipping worker is started.

## HTTP routes

Fastify registers:

- `GET /health`
- `POST /webhooks/:system/:event`

Webhook ingestion validates the CloudEvent, verifies HMAC when enabled, checks deduplication, persists a pending Trigger, and returns `202 Accepted`.

## Trigger Processing

The processing worker claims pending Triggers, runs all matching Adapters, and atomically persists the complete Action set. A Trigger with no matching Adapter completes with zero Actions. `TRIGGER_PROCESSING_MAX_ATTEMPTS` bounds whole-stage retries, and a terminal or exhausted Trigger becomes `failed`.

## Action Delivery

The action-delivery worker claims durable Actions independently. It records every delivery attempt and current Result, applies terminal/retryable classification, and uses `ACTION_DELIVERY_MAX_ATTEMPTS` as the per-Action cap. Mapping-persistence retries reuse the completed destination response and never redeliver the external operation.

## Cleanup

The cleanup worker uses `RETENTION_DAYS` for all authoritative APP records. It deletes each expired Trigger's Results and Actions with the Trigger itself.

## Shutdown

On `SIGINT` or `SIGTERM`, Bridgekit stops Fastify, stops Bree, and closes the APP Database. Startup and cleanup errors are explicit.
