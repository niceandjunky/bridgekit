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

Fastify owns HTTP ingestion. The Bree processing worker owns asynchronous Trigger processing and destination delivery. The cleanup worker owns retention of expired authoritative APP records.

## HTTP surface

Bridgekit registers two route families:

- `GET /health`
- `POST /webhooks/:system/:event`

There is no action override or management API. Operational changes are made through validated configuration and deliberate APP Database maintenance.

## Authoritative APP Database

The APP Database is the sole authoritative store for:

- Triggers and deduplication state;
- durable Actions;
- delivery Results and retry state;
- identity mappings;
- polling and reconciliation audit records.

SQLite is the Current driver. Other APP Database engines remain Planned until their driver, migrations, configuration, and operational contract are implemented.

No external Core ledger is contacted, replicated, or backfilled.

## TAR lifecycle

1. **Trigger:** webhook validation, deduplication, and durable Trigger persistence happen synchronously.
2. **Action:** the processing worker resolves matching Adapters and records their complete Action set.
3. **Result:** each delivery outcome is stored independently with explicit retry semantics.

Adapters prepare resolved identity context and deterministically transform a Trigger into a target operation. Trigger processing owns Action construction and delivery; the HTTP handler returns before either occurs.

## Asynchronous processing

The processing worker:

1. Claims a pending Trigger.
2. Finds every matching Adapter in stable order.
3. Records each Action durably.
4. Delivers each Action to its target.
5. Records a Result with `SUCCESS`, `FAILED`, or `RETRY_PENDING`.
6. Persists any mapping intent.
7. Marks the Trigger `processed` when no retryable work remains.

`MOCK_OUTBOUND=true` short-circuits the outbound target call after the Action is recorded and writes a simulated successful Result.

## Resilience

- A Trigger claim is reclaimable after its timeout.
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
