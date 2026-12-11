# ADR-0006: Async Trigger Processing and Identity-Aware Adapter Preparation

> **Audience:** Maintainers and contributors changing Trigger Processing, Action Delivery, or Adapter preparation.

**Status:** Accepted
**Date:** 2026-11-24
**Authors:** @niceandjunky, Copilot
**Related:** ADR-0001, ADR-0004, ADR-0005

---

## Decision

Webhook ingestion remains synchronous only through durable Trigger persistence. It validates and atomically accepts the event, creating the Trigger as `pending` or recognizing it as a duplicate, and returns `202 Accepted` without invoking Adapters. A Bree `TriggerProcessor` later claims pending Triggers and atomically persists the complete set of prepared Actions. A separate `ActionDelivery` stage owns destination calls, Results, retries, and post-delivery mapping persistence.

Adapters use a breaking, identity-aware contract with two distinct phases:

- `prepare(trigger, context)` may read the mapping ledger through an injected `AppClient` and resolve target dependencies.
- `transform(trigger, prepared, context)` is synchronous and deterministic, producing an Action payload, target operation, and optional mapping intent.

The processor injects canonical `AppClient` identifiers and keeps authoritative TAR reads and writes behind Engine TAR. Action Delivery resolves a driver by `targetSystem` and the configured Connection Type rather than embedding target-specific I/O. Webhook handlers and Adapters do not write TAR tables or external target databases directly.

## Multi-Adapter TAR Model

Each matching Adapter receives a stable zero-based `actionIndex`, sorted by `targetSystem` and Adapter `name`. A matched Trigger either durably commits every Action or commits none. Each durable Action later acquires one current-state Result keyed by `(transaction_id, action_index)` plus append-only delivery-attempt history.

The local schema supports one-to-many Actions and Results. Preparation and transformation failures leave no partial Action set. Engine TAR is the authoritative persistence boundary for Trigger, Action, Result, and delivery-attempt records.

## Processing and Retry Semantics

A Trigger with no matching Adapters is marked `processed`. Otherwise, the processor claims each pending Trigger as `processing`, prepares every matching Adapter, commits all Actions in one transaction, and marks the Trigger `processed`. A retryable processing failure leaves the complete stage retryable up to `TRIGGER_PROCESSING_MAX_ATTEMPTS` total attempts, including the initial attempt; terminal or exhausted processing failures become `failed`. Stale processing claims are reclaimable after a configured timeout.

`Action.status` uses `PENDING`, `PROCESSING`, `SUCCESS`, and `FAILED`. Action Delivery has its own `ACTION_DELIVERY_MAX_ATTEMPTS` total-attempt cap and attempt history, including the initial attempt. Trigger completion never depends on any later Action outcome.

Failure categories are `TRANSFORMATION`, `APP_CLIENT`, `DELIVERY`, `MAPPING_PERSISTENCE`, and `INTERNAL`:

- Missing or invalid source data, missing referenced mappings, and constraint violations are terminal unless a documented retry policy says otherwise.
- Unavailable mapping databases, `5xx` responses, and ambiguous network failures are retryable.
- A delivery error that may have reached the target is marked ambiguous and is redelivered only with the Action's stable idempotency key.
- If delivery succeeds but `createMapping` fails, delivery retries mapping persistence only and must not redeliver.

## AppClient and Real Integration

`AppClient` accepts canonical entity and system identifiers and raises `AppClientError` with `operation`, `reason`, and `cause`. Reasons distinguish `MAPPING_NOT_FOUND`, `DATABASE_UNAVAILABLE`, and `CONSTRAINT_VIOLATION` so retry policy is not inferred from generic error text.

The first production flow is HR `new-employee-joins` to Learning. It may resolve an optional manager mapping, transforms the employee into a Learning creation operation, and records a mapping intent. The second Current Adapter updates an existing Learning employee for HR `employee-updated`. `ActionDelivery` resolves the configured Learning Action Delivery Driver and creation then calls `createMapping` after success. The API driver sends `Idempotency-Key` using validated `LEARNING_API_URL` and `LEARNING_API_TOKEN` values. The system-specific SQLite driver writes the canonical Learning employee schema at `LEARNING_CONNECTION_STRING`. Tests use controlled clients and databases with the default `AppDatabaseClient`.

## Worker and Persistence Consequences

Bootstrap schedules separate trigger-processing and action-delivery Bree workers, both using `PROCESSING_INTERVAL_SECONDS`, plus the APP record cleanup worker. Each worker opens its configured dependencies per worker process and catches top-level failures.

The APP Database remains authoritative after delivery. Schema migration rebuilds legacy TAR tables, assigns existing rows `action_index = 0`, enforces uniqueness on `(transaction_id, action_index)`, and removes obsolete shipping metadata without deleting records.

## Rationale

Synchronous Adapter execution would keep the webhook caller coupled to mapping lookups and external systems and would violate ADR-0004's immediate-`202` decision. A pure-transform-only Adapter, however, cannot satisfy ADR-0005's identity resolution and creation workflows without hiding I/O elsewhere. The explicit `prepare`/`transform` split preserves deterministic transformation while making required I/O, failure ownership, and retry behavior visible.

Ticket #70 may introduce a breaking contract because Bridgekit has no consumers yet. A compatibility `handle` path would retain the ambiguity this decision is intended to remove.

## Revisions

This ADR preserves ADR-0004's asynchronous-ingestion and `TriggerProcessor` decisions, but replaces its description of Adapters as pure functions with the identity-aware two-phase contract above. It clarifies ADR-0005's webhook workflow without changing the centralized mapping ledger or system-registry model. ADR-0007 supplies the System Connection and Action Delivery Driver selection policy for the `ActionDelivery` stage.
