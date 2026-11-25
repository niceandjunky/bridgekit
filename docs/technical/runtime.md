# Bridgekit Runtime

## Startup

`npm start` runs the compiled server. Configuration is loaded and validated with Zod before the APP Database is opened and migrated.

Bootstrap validates the system registry and sync policies, probes configured systems, and starts Bree. An unavailable non-APP system is reported as a warning; APP Database initialization failures stop startup.

The default workers are:

- `processing-worker`, scheduled by `PROCESSING_INTERVAL_MS`;
- `cleanup-worker`, scheduled by `CLEANUP_INTERVAL_MS`.

No separate shipping worker is started.

## HTTP routes

Fastify registers:

- `GET /health`
- `POST /webhooks/:system/:event`

Webhook ingestion validates the CloudEvent, verifies HMAC when enabled, checks deduplication, persists a pending Trigger, and returns `202 Accepted`.

## Processing

The processing worker claims pending Triggers, runs matching Adapters, persists Actions and Results, and delivers to target systems. It records mapping state in the APP Database and retries only outcomes classified as retryable.

## Cleanup

The cleanup worker uses `RETENTION_DAYS` for all authoritative APP records. It deletes each expired Trigger's Results and Actions with the Trigger itself.

## Shutdown

On `SIGINT` or `SIGTERM`, Bridgekit stops Fastify, stops Bree, and closes the APP Database. Startup and cleanup errors are explicit.
