# ADR-0001: Trigger-Action-Result Event Model

> **Audience:** Maintainers and contributors implementing TAR lifecycle and Adapter behavior.

**Status:** Accepted  
**Date:** 2026-11-20  
**Authors:** @niceandjunky  
**Supersedes in part:** implementation details are clarified by ADR-0006

## Context

Bridgekit must acknowledge source webhooks promptly while durably representing destination work and outcome. A single source event may produce zero or more destination-specific operations, and each operation needs independent delivery state.

## Decision

Use three persisted concepts:

1. **Trigger:** the validated source event.
2. **Action:** one destination-specific operation created from a Trigger.
3. **Result:** the current outcome and retry state for an Action Delivery.

### Trigger ingestion

HTTP validation, HMAC verification when enabled, one-hour deduplication, and pending Trigger persistence happen synchronously. The HTTP request returns `202` before Adapters run.

### Action preparation

Trigger Processing resolves all registered Adapters for `(sourceSystem, eventType)`. For each match it runs asynchronous preparation and deterministic transformation, then atomically persists the complete Action set. A zero-match Trigger is a successful zero-Action processing result; partial Action sets are never committed.

### Action delivery

Action Delivery is a separate stage. It invokes the target operation, records append-only attempts and the current Result, and owns target-response and mapping-persistence retry decisions. Trigger completion does not depend on later delivery outcomes.

## Adapter contract

An Adapter has:

- a stable `name`;
- a `targetSystem`;
- asynchronous `prepare(trigger, context)`;
- synchronous deterministic `transform(trigger, prepared, context)`.

As a concrete Client Project example, its Current registry contains HR
`new-employee-joins` and `employee-updated` to Learning. This is not an Engine
policy: registry lookup is implemented by `findAdapters`, and Client Project
registrations are supplied through the contribution seam.

## Retry and idempotency

Trigger Processing and Action Delivery have independent configured caps and counters. Each Action has a stable idempotency key derived from its transaction and action index. Ambiguous delivery may be retried with that key. A retry never means creating a new source Trigger.

## Consequences

- Webhook latency is independent of destination work.
- One Trigger can create multiple independent Actions without partial persistence.
- One Action's delivery retries do not restart another Action or the Trigger.
- The APP Database is authoritative for the complete local lifecycle.
- ADR-0012 owns the accepted Sync lifecycle. This ADR remains limited to TAR
  Trigger Processing and Action Delivery and does not duplicate that lifecycle.
- Generic system support must be implemented and registered before it is advertised as Current.

## Related decisions

- [ADR-0002](./0002-sqlite-primary-logging-architecture.md): APP Database authority.
- [ADR-0004](./0004-webhook-handler-decomposition.md): HTTP and ingestion decomposition.
- [ADR-0005](./0005-pluggable-multi-system-architecture.md): Planned multi-system design.
- [ADR-0006](./0006-async-trigger-processing-and-adapter-preparation.md): preparation and retry ownership.
- [ADR-0012](./0012-engine-owned-sync-lifecycle.md): Engine-owned Sync
  lifecycle and its boundary with Client Project contributions.
