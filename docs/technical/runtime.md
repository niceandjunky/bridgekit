# Bridgekit Runtime

> **Audience:** Engineers and operators responsible for running, configuring, and debugging Bridgekit.
>
> This document owns startup, APP Database, worker lifecycle, configuration, and shutdown. The [webhook contract](./webhooks.md) owns the HTTP request and response surface.

## Startup

`npm start` runs the compiled server. Environment and system configuration are validated before the APP Database is opened and migrated. APP Database initialization failure stops startup.

Bootstrap validates the system registry and synchronization policies, attempts configured external-system initialization, and starts Bree. Current external HR and Learning initializers are not registered, so those systems are reported unavailable without preventing the APP runtime from starting.

`APP_DB_DRIVER=sqlite` is the only **Current** APP Database driver. `postgres`, `mysql`, and `mariadb` are **Planned** and rejected before any connection or migration attempt. Higher-level code uses `AppPersistence`; SQLite construction and migrations remain inside the database implementation.

## Configuration

Configuration is validated at bootstrap. Start from `.env.example` and supply:

| Variable | Current default | Ownership |
| --- | --- | --- |
| `APP_DB_DRIVER` | `sqlite` | APP Database driver; only SQLite is Current |
| `APP_DB_CONNECTION` | Required | SQLite database path |
| `HR_DB_CONNECTION` | Required | HR system connection string validated at bootstrap |
| `LEARNING_DB_CONNECTION` | Required | Learning system connection string validated at bootstrap |
| `NODE_ENV` | `development` | `development`, `production`, or `test` |
| `PORT` | `3000` | Fastify listener |
| `<SYSTEM>_POLL_INTERVAL_MINUTES` | `APP`/`HR` 360; `LEARNING` 60 | Parsed registry configuration; no Current polling worker consumes it |
| `DB_SSL` | `false` | Global fallback for enabled-system database SSL |
| `<SYSTEM>_DB_SSL` | `DB_SSL` | Per-system override for `APP`, `HR`, or `LEARNING` |
| `DB_SSL_CA_PATH` | none | Global CA path fallback |
| `<SYSTEM>_DB_SSL_CA_PATH` | `DB_SSL_CA_PATH` | Per-system CA path override |
| `PROCESSING_INTERVAL_MS` | `10000` | Trigger Processing and Action Delivery schedule |
| `TRIGGER_PROCESSING_MAX_ATTEMPTS` | `5` | Trigger Processing retry cap |
| `ACTION_DELIVERY_MAX_ATTEMPTS` | `5` | Action Delivery retry cap |
| `STUCK_THRESHOLD_SECONDS` | `300` | Validated but not consumed by a Current runtime check |
| `CLEANUP_INTERVAL_MS` | `3600000` | Cleanup schedule |
| `RETENTION_DAYS` | `30` | APP history retention |
| `MOCK_OUTBOUND` | `false` | Simulated target delivery after Action persistence |
| `LEARNING_API_URL` | Required in real outbound mode | Learning base URL |
| `LEARNING_API_TOKEN` | Required in real outbound mode | Learning bearer token |

Webhook authentication variables and signature behavior are defined in the [webhook contract](./webhooks.md).

## APP Database

The configured APP Database is authoritative for Triggers, Actions, Results, mappings, retry state, and operational history. Webhook ingestion writes a pending Trigger before returning `202`; Trigger Processing later atomically creates a complete Action set; Action Delivery records target outcomes independently.

The default development path is `.data/app.db`. Inspect it with `./scripts/query-buffer.sh`. Bridgekit does not contact, replicate to, or backfill an external Core service.

Back up the configured APP Database while Bridgekit is stopped:

```bash
cp .data/app.db .data/app.db.backup.$(date +%Y%m%d-%H%M%S)
```

Pending migrations run at startup. Migration 12 removed obsolete Core shipping metadata while preserving TAR, mapping, and retry records.

## Worker lifecycle

Bootstrap schedules:

- `processing-worker` every `PROCESSING_INTERVAL_MS`;
- `action-delivery-worker` every `PROCESSING_INTERVAL_MS`;
- `cleanup-worker` every `CLEANUP_INTERVAL_MS`.

There is no **Current** polling, reconciliation, Core shipping, or delivery-replay worker.

### Trigger Processing

The worker claims pending or stale Triggers. For every matching registered Adapter, it runs `prepare`, then deterministic `transform`, and atomically writes the complete Action set. No matching Adapters is a successful zero-Action result.

- Retry cap: `TRIGGER_PROCESSING_MAX_ATTEMPTS`.
- Retry schedule: fixed `PROCESSING_INTERVAL_MS`.
- Retryable: unavailable mapping database and unexpected internal failure.
- Terminal: malformed input, transformation errors, and explicit non-retryable `AppClient` errors.

Terminal or exhausted failures mark the Trigger `failed`.

### Action Delivery

The delivery worker claims durable Actions independently and owns each attempt and current Result.

- Successful target responses complete the Action.
- HTTP 4xx responses are terminal.
- HTTP 5xx and ambiguous network outcomes are retryable.
- Ambiguous delivery reuses the Action's stable idempotency key.
- Retryable mapping persistence after a successful create retries only the mapping write.

The retry cap and counter are independent of Trigger Processing.

## Offline outbound mode

After an Action is durable, `MOCK_OUTBOUND=true` skips the external Learning call and records a simulated successful Result. It does not bypass validation, Action construction, mapping behavior, or persistence.

## Cleanup

Cleanup deletes expired Results, delivery-attempt rows, Actions, and Triggers in one transaction according to `RETENTION_DAYS`. Retention applies to the authoritative APP history without a shipping acknowledgement dependency.

## Shutdown and failures

On `SIGINT` or `SIGTERM`, Bridgekit closes Fastify, stops Bree, and closes the APP Database. Worker failures are isolated from the HTTP process; startup and cleanup failures are surfaced explicitly.

## Run

```bash
npm run build
npm start
curl http://localhost:3000/health
```

## Deployment

Run Bridgekit as a long-lived Node.js 20+ process:

1. Install production dependencies.
2. Provide the validated environment and system connection configuration.
3. Run `npm run build`.
4. Start the compiled process with `npm start`.
5. Persist and back up the configured APP Database location.
6. Terminate or proxy inbound transport according to the hosting environment; Bridgekit itself provides the Fastify HTTP listener.

Pending database migrations run during each startup. Keep the APP Database file available across process replacements.

## Debugging

- Check `GET /health` for the Fastify and APP Database state.
- Read startup validation errors before investigating downstream worker behavior.
- Inspect workers' process output for Trigger Processing, Action Delivery, and Cleanup failures.
- Use `./scripts/query-buffer.sh` to inspect the authoritative APP Database.
- Use the [webhook troubleshooting section](./webhooks.md#troubleshooting) for request, HMAC, Trigger, and Action symptoms.
