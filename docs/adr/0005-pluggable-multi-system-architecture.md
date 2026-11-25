# ADR-0005: Planned Pluggable Multi-System Architecture

> **Audience:** Maintainers evaluating Planned multi-system identity and synchronization design.

**Status:** Accepted design, not fully implemented
**Date:** 2026-11-23  
**Authors:** @niceandjunky

## Scope status

This ADR preserves a target model for future multi-system identity work. It is not evidence that polling, reconciliation, CMS, CRM, or additional source integrations are Current.

Current runtime scope is:

- HR `new-employee-joins` to Learning;
- HR `employee-updated` to Learning;
- SQLite APP persistence;
- Trigger Processing, Action Delivery, and cleanup workers.

Current APP mappings support those flows. The richer registry, sync policies, polling runs, reconciliation workers, and administrative workflow described below are Planned until corresponding runtime workers and external connections are implemented.

## Planned direction

Each external system should be pluggable behind a named registry entry. The APP Database remains the authority for canonical identity mappings, while external systems remain owners of their business records.

### Planned identity mapping

A mapping links an APP canonical entity identity to one external system identifier. A mapping has states such as `UNMAPPED`, `PENDING_MANUAL_REVIEW`, `MAPPED`, and `ARCHIVED`. Adapters may use a unique `MAPPED` association.

Current HR-to-Learning Adapters already use `AppClient.getMapping` and `createMapping`. That current use does not imply that the broader reconciliation pipeline exists.

### Planned polling

Polling would read an external system snapshot into `sync_logs` with an idempotent run identifier and record `polling_runs`. No Current worker calls an external polling source or writes those records.

### Planned reconciliation

Reconciliation would compare sync snapshots, create or reuse canonical mappings, classify ambiguous candidates, and record policy outcomes in `reconciliation_runs`. No Current worker performs these steps.

### Current Adapter ownership

The implemented two-phase Adapter contract is governed by ADR-0006:

- `prepare` resolves mappings through `AppClient`;
- `transform` deterministically creates one Action operation;
- Action Delivery owns external calls and mapping persistence;
- retry state remains separate for Trigger Processing and Action Delivery.

## Data-model reservation

The SQLite schema already contains tables and persistence methods for planned sync and reconciliation concepts. Their existence supports future implementation and tests; it is not a Current worker inventory.

## Consequences

- Polling and reconciliation must not be described as running in Current runtime inventories.
- CMS, CRM, booking, and recruitment require separate registrations, clients, and acceptance tests.
- HR-to-Learning behavior should remain the business baseline.
- New drivers remain separate Planned work; only SQLite is Current for the APP Database.
- Each future capability needs an implementation ticket and runtime verification before its status changes from Planned.

## Related decisions

- [ADR-0001](./0001-trigger-action-result-event-model.md): TAR lifecycle.
- [ADR-0002](./0002-sqlite-primary-logging-architecture.md): APP persistence authority.
- [ADR-0006](./0006-async-trigger-processing-and-adapter-preparation.md): Current Adapter and retry contract.
