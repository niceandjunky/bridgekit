# ADR-0005: Planned Pluggable Multi-System Architecture

> **Audience:** Maintainers evaluating Planned multi-system identity and synchronization design.

**Status:** Accepted design, not fully implemented
**Date:** 2026-11-23  
**Authors:** @niceandjunky

## Scope status

This ADR preserves the still-Planned target model for richer multi-system
identity and administration. ADR-0012 separately accepts the generic Sync
lifecycle and Engine ownership. This ADR is not evidence that additional
source/destination registrations or administrative integrations are Current.

The original concrete Client Project scope was:

- HR `new-employee-joins` to Learning;
- HR `employee-updated` to Learning;
- SQLite APP persistence;
- Trigger Processing, Action Delivery, and cleanup workers.

That example does not define the reusable platform vocabulary. The richer
registry, additional System registrations, and administrative workflow
described below remain Planned. Sync lifecycle commands, Poll Run and
Reconciliation Run coordination, and schedule coordination are Current under
ADR-0012; each Client Project still contributes its concrete drivers, policies,
and reconciliation semantics.

## Planned direction

Each external system should be pluggable behind a named registry entry. The APP Database remains the authority for canonical identity mappings, while external systems remain owners of their business records.

### Planned identity mapping

A mapping links an APP canonical entity identity to one external system identifier. A mapping has states such as `UNMAPPED`, `PENDING_MANUAL_REVIEW`, `MAPPED`, and `ARCHIVED`. Adapters may use a unique `MAPPED` association.

Implemented Adapters may use `AppClient` to resolve or create mappings. Their
use of the identity ledger does not imply that every broader multi-System
administration capability exists.

### Sync contribution boundary

Client Projects contribute Polling Drivers, Poll Mappers, and synchronization
policy for their registered Systems. The Engine-owned lifecycle in ADR-0012
coordinates their complete snapshot, reconciliation, TAR, revision, and
schedule state. This ADR's Planned scope is the broader multi-System identity
and administration model, not whether a generic Sync Worker exists.

### Planned multi-System expansion

Additional Systems may reuse the accepted Sync lifecycle to compare snapshots,
create or reuse mappings, classify ambiguous candidates, and record policy
outcomes. Support for those Systems requires explicit registrations and
acceptance coverage; this ADR does not make every imagined System Current.

### Current Adapter ownership

The implemented two-phase Adapter contract is governed by ADR-0006:

- `prepare` resolves mappings through `AppClient`;
- `transform` deterministically creates one Action operation;
- Action Delivery owns external calls and mapping persistence;
- retry state remains separate for Trigger Processing and Action Delivery.

## Data-model reservation

The SQLite schema and Engine persistence expose the accepted Sync occurrence
and schedule lifecycle. Historical or future multi-System administration tables
do not, by themselves, make a particular System integration Current.

## Consequences

- ADR-0012, not this record, defines the Current Sync lifecycle and ownership.
- This ADR remains Planned guidance only for the distinct broader multi-System
  identity and administration target.
- CMS, CRM, booking, and recruitment require separate registrations, clients, and acceptance tests.
- Existing Client Project behavior may remain its business baseline without
  becoming reusable Engine policy.
- New drivers remain separate Planned work; SQLite and PostgreSQL are Current
  APP Database drivers, while MySQL and MariaDB remain Planned.
- Each future capability needs an implementation ticket and runtime verification before its status changes from Planned.

## Related decisions

- [ADR-0001](./0001-trigger-action-result-event-model.md): TAR lifecycle.
- [ADR-0002](./0002-sqlite-primary-logging-architecture.md): APP persistence authority.
- [ADR-0006](./0006-async-trigger-processing-and-adapter-preparation.md): Current Adapter and retry contract.
- [ADR-0012](./0012-engine-owned-sync-lifecycle.md): accepted generic Sync
  lifecycle and Client Project contribution boundary.
