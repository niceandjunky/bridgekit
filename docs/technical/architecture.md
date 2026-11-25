# Bridgekit Architecture

Bridgekit is a middleware runtime for ingesting webhook events, preparing destination-specific Actions, delivering them, and retaining the resulting TAR history.

## Runtime topology

```text
Source systems -> Fastify webhooks -> APP Database
                                      |
                                  Bree workers
                                      |
                              Adapters and target systems
```

Fastify owns HTTP ingestion. Separate Bree workers own Trigger Processing and Action Delivery; the cleanup worker owns retention of expired authoritative APP records.

## HTTP surface

Bridgekit registers two route families:

- `GET /health`
- `POST /webhooks/:system/:event`

There is no action override or management API. Operational changes are made through validated configuration and deliberate APP Database maintenance.

## Authoritative APP Database

The APP Database is the sole authoritative store for:

- Triggers and deduplication state;
- durable Actions;
- delivery Results, attempt history, and retry state;
- identity mappings;
- polling and reconciliation audit records.

SQLite is the Current driver. Other APP Database engines remain Planned until their driver, migrations, configuration, and operational contract are implemented.

The `AppPersistence` interface is the runtime boundary for all durable APP operations. The SQLite implementation owns driver construction and migrations; higher-level modules do not open or type against `better-sqlite3`. `APP_DB_DRIVER=postgres`, `APP_DB_DRIVER=mysql`, and `APP_DB_DRIVER=mariadb` are rejected before connection setup instead of silently falling back to SQLite.

APP Database configuration is independent from external system configuration. HR, Learning, CRM, and other system connections may use their own drivers; their availability and schemas are not part of the authoritative APP Database.

No external Core ledger is contacted, replicated, or backfilled.

## TAR lifecycle

1. **Trigger:** webhook validation, deduplication, and durable Trigger persistence happen synchronously.
2. **Action:** the processing worker resolves matching Adapters and records their complete Action set.
3. **Result:** each delivery outcome is stored independently with explicit retry semantics.

Adapters prepare resolved identity context and deterministically transform a Trigger into a target operation. Trigger Processing owns only atomic Action construction. Action Delivery owns destination calls and mapping creation after delivery; the HTTP handler returns before either stage runs.

## Asynchronous processing

The processing worker:

1. Claims a pending Trigger.
2. Finds every matching Adapter in stable order.
3. Prepares and transforms every matched Adapter.
4. Atomically records the complete Action set.
5. Marks the Trigger `processed` once, even if later delivery fails.

The action-delivery worker independently claims each durable Action, records an attempt, performs the target operation, persists any mapping intent, and updates the current Result. One Action's retries do not restart another Action or its Trigger. `MOCK_OUTBOUND=true` short-circuits the outbound call only after the Action is durable.

## Resilience

- A Trigger claim is reclaimable after its timeout.
- Trigger Processing and Action Delivery have separate attempt caps.
- Ambiguous delivery uses stable idempotency keys.
- Retryable delivery and mapping-persistence failures remain local.
- Bree workers catch failures and exit without crashing Fastify.
- Database migrations are idempotent and preserve existing local records.

## Retention

`RETENTION_DAYS` applies uniformly to authoritative records. Cleanup deletes expired Results and Actions before their Trigger in one transaction. Retention is not based on a shipping or acknowledgement state.

## Related decisions

- [ADR-0001](../adr/0001-trigger-action-result-event-model.md)
- [ADR-0004](../adr/0004-webhook-handler-decomposition.md)
- [ADR-0005](../adr/0005-pluggable-multi-system-architecture.md)
- [ADR-0006](../adr/0006-async-trigger-processing-and-adapter-preparation.md)
- [GLOSSARY](../../GLOSSARY.md)
