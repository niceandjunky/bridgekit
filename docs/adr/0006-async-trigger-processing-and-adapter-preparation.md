# ADR-0006: Async Trigger Processing and Identity-Aware Adapter Preparation

**Status:** Accepted
**Date:** 2026-11-24
**Authors:** @niceandjunky, Copilot
**Related:** ADR-0001, ADR-0004, ADR-0005

---

## Decision

Webhook ingestion remains synchronous only through durable Trigger persistence. It validates and deduplicates the event, logs the Trigger as `pending`, and returns `202 Accepted` without invoking Adapters. A Bree `TriggerProcessor` later claims pending Triggers and owns Adapter preparation, Action/Result TAR logging, target delivery, and post-delivery mapping persistence.

Adapters use a breaking, identity-aware contract with two distinct phases:

- `prepare(trigger, context)` may read the mapping ledger through an injected `AppClient` and resolve target dependencies.
- `transform(trigger, prepared, context)` is synchronous and deterministic, producing an Action payload, target operation, and optional mapping intent.

The processor injects canonical `AppClient` identifiers, resolves target clients by `targetSystem`, and keeps TAR reads and writes behind `TARLogger`. `TARLogger` is the SQLite outbox boundary; Core receives canonical TAR records later through the shipping worker. Webhook handlers and Adapters do not write TAR tables directly.

## Multi-Adapter TAR Model

Each matching Adapter receives a stable zero-based `actionIndex`, sorted by `targetSystem` and Adapter `name`. Every matched Adapter produces one Action and one current-state Result keyed by `(transaction_id, action_index)`. Adapter-local failures do not prevent other matching Adapters from being attempted.

The local schema supports one-to-many Actions and Results. Preparation and transformation failures use nullable transformed payloads and nullable HTTP status values because no outbound request occurred. `TARLogger` creates or updates Action/Result records idempotently, including failure and retry state.

## Processing and Retry Semantics

A Trigger with no matching Adapters is marked `processed`. Otherwise, the processor claims each pending Trigger as `processing`, attempts every matching Adapter, and marks the Trigger `processed` after all per-Action outcomes are durable. Stale processing claims are reclaimable after a configured timeout.

`Action.status` uses `PENDING`, `PROCESSING`, `SHIPPED`, and `FAILED`. Result metadata carries failure category, retryability, ambiguity, attempt details, and the preserved external ID when mapping persistence must be retried.

Failure categories are `TRANSFORMATION`, `APP_CLIENT`, `DELIVERY`, `MAPPING_PERSISTENCE`, and `INTERNAL`:

- Missing or invalid source data, missing referenced mappings, and constraint violations are terminal unless a documented retry policy says otherwise.
- Unavailable mapping databases, `5xx` responses, and ambiguous network failures are retryable.
- A delivery error that may have reached the target is marked ambiguous and uses the target client's stable idempotency key.
- If delivery succeeds but `createMapping` fails, processing retries mapping persistence only and must not redeliver.

## AppClient and Real Integration

`AppClient` accepts canonical entity and system identifiers and raises `AppClientError` with `operation`, `reason`, and `cause`. Reasons distinguish `MAPPING_NOT_FOUND`, `DATABASE_UNAVAILABLE`, and `CONSTRAINT_VIOLATION` so retry policy is not inferred from generic error text.

The first production Adapter is HR `new-employee-joins` to Learning. It may resolve an optional manager mapping, transforms the employee into a Learning creation operation, and records a mapping intent. `TriggerProcessor` delivers through an injected `LearningClient`, then calls `createMapping` after success. The production client is HTTP-based, sends `Idempotency-Key`, and reads `LEARNING_API_URL` plus `LEARNING_API_TOKEN`; tests use an in-memory client with the default `AppDatabaseClient`. Real production outbound mode rejects missing Learning credentials.

## Worker and Persistence Consequences

Bootstrap always schedules a trigger-processing Bree worker independently of Core shipping. The worker uses its own `PROCESSING_INTERVAL_MS` setting and opens its own configured dependencies per worker process. `SHIPPING_DRIVER` controls Core transport only; it does not disable destination processing.

Core shipping remains asynchronous. It ships the Trigger independently, then each completed Action/Result pair, and marks the Trigger as shipped only after every applicable local TAR record has been shipped. Schema migration must rebuild legacy single-Action tables, assign existing rows `action_index = 0`, and enforce uniqueness on `(transaction_id, action_index)`.

## Rationale

Synchronous Adapter execution would keep the webhook caller coupled to mapping lookups and external systems and would violate ADR-0004's immediate-`202` decision. A pure-transform-only Adapter, however, cannot satisfy ADR-0005's identity resolution and creation workflows without hiding I/O elsewhere. The explicit `prepare`/`transform` split preserves deterministic transformation while making required I/O, failure ownership, and retry behavior visible.

Ticket #70 may introduce a breaking contract because Bridgekit has no consumers yet. A compatibility `handle` path would retain the ambiguity this decision is intended to remove.

## Revisions

This ADR preserves ADR-0004's asynchronous-ingestion and `TriggerProcessor` decisions, but replaces its description of Adapters as pure functions with the identity-aware two-phase contract above. It clarifies ADR-0005's webhook workflow without changing the centralized mapping ledger or system-registry model.
