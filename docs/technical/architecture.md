# Bridgekit Architecture

> **Audience:** Engineers and maintainers reviewing the system topology and component boundaries.

Bridgekit ingests webhook events, atomically prepares durable destination Actions, delivers those Actions, and retains the resulting TAR history.

## Runtime topology

```text
Source system
    |
    v
Fastify webhook route -> APP Database
                            |
                       Bree workers
                            |
              Trigger Processing -> durable Actions
                            |
                 Action Delivery -> target system
```

The HTTP handler owns ingestion only. Trigger Processing and Action Delivery are separate stages with separate retry ownership. Cleanup maintains expired APP history.

## HTTP boundary

Current route families:

- `GET /health`
- `POST /webhooks/:system/:event`

There is no action-management route.

The webhook route does not dispatch Adapters directly. It validates, verifies the current HMAC secret when enabled, deduplicates, persists a pending Trigger, and returns `202`.

## Registered integrations

The Current Adapter registry contains:

- HR `new-employee-joins` -> Learning `createEmployee`
- HR `employee-updated` -> Learning `updateEmployee`

A route can accept another valid `(system, event)` pair, but with no matching Adapter Trigger Processing records zero Actions. That accepted route is not a registered integration.

## Authoritative APP Database

The APP Database is the sole authoritative store for:

- Triggers and one-hour deduplication state;
- durable Actions;
- Results and Action delivery attempt history;
- mappings and retry state;
- planned-data-model tables for polling and reconciliation records.

SQLite is Current. Other APP Database drivers are Planned and rejected by current configuration. `AppPersistence` is the application boundary; higher-level HTTP, worker, mapping, health, and cleanup code does not construct `better-sqlite3` directly.

No Core/MCP shipping service is part of the runtime.

## TAR lifecycle

1. **Trigger:** synchronous validation, HMAC, deduplication, and pending Trigger persistence.
2. **Action:** Trigger Processing prepares and transforms every matching Adapter, then atomically persists the complete Action set.
3. **Result:** Action Delivery independently calls the destination and records delivery/mapping outcomes and attempts.

The Trigger is `processed` after Action construction, regardless of later delivery outcomes. A zero-Adapter Trigger is also `processed`.

Adapters expose asynchronous `prepare` for mapping lookups and synchronous deterministic `transform` for the target operation. Delivery and mapping persistence are not Adapter responsibilities.

## Retry ownership

- Trigger Processing retries transformation-stage failures using `TRIGGER_PROCESSING_MAX_ATTEMPTS`.
- Action Delivery retries a durable Action using `ACTION_DELIVERY_MAX_ATTEMPTS`.
- Both stages currently run on `PROCESSING_INTERVAL_MS`; this is a fixed polling interval, not exponential backoff.
- One Action's state does not affect another Action or its parent Trigger.
- Terminal failures stop; ambiguous deliveries reuse a stable idempotency key.
- A successful external create followed by mapping failure retries mapping persistence without repeating delivery.

## Worker isolation

Bree runs isolated Worker Threads for processing, delivery, and cleanup. Each worker catches top-level failures, records a best-effort worker failure when the database is available, and exits without crashing Fastify.

Polling and reconciliation are represented in the data model and design decisions, but no Current Bree workers implement them.

## Retention

`RETENTION_DAYS` controls one uniform lifetime. Cleanup removes a Trigger's Results, Action attempt history, and Actions before deleting the Trigger. It does not wait for an external acknowledgement.

## Decisions

- [ADR-0002](./../adr/0002-sqlite-primary-logging-architecture.md): authoritative APP persistence.
- [ADR-0004](./../adr/0004-webhook-handler-decomposition.md): webhook decomposition.
- [ADR-0006](./../adr/0006-async-trigger-processing-and-adapter-preparation.md): asynchronous processing and retry ownership.
- [ADR-0005](./../adr/0005-pluggable-multi-system-architecture.md): Planned polling/reconciliation design.
