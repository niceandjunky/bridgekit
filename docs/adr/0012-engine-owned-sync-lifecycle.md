# ADR-0012: Engine-Owned Sync Lifecycle

> **Audience:** Maintainers implementing Sync lifecycle behavior in the Engine
> or a Client Project.

**Status:** Accepted  
**Date:** 2026-12-05  
**Authors:** @niceandjunky, Copilot  
**Related:** ADR-0001, ADR-0005, ADR-0010, ADR-0011
**Supersedes:** The generic Sync lifecycle architecture in
[ADR-0010](./archive/0010-poll-and-sync-process.md)

## Context

Bridgekit must let a Client Project supply domain-specific synchronization
behavior without allowing that contribution to reimplement or bypass the
durable lifecycle that makes synchronization safe to operate.

Sync inspection, review, refresh, activation, reconciliation, and schedule
coordination depend on the same authoritative state. If a Client Project could
compose those persistence operations independently, equivalent commands could
use different transition rules, different transaction boundaries, stale evidence,
or incomplete failure recording. The Engine therefore needs one cross-cutting
ownership boundary rather than a collection of domain-specific persistence
adapters.

The APP Database is the sole authoritative store for this lifecycle. External
Systems remain authorities for their own business records, but their snapshots
do not replace the APP Database's TAR, mapping, Sync occurrence, revision, or
schedule state.

## Decision

The Engine owns the generic Sync lifecycle:

- lifecycle commands and their validation;
- state transitions and phase preconditions;
- command ordering and occurrence identity;
- revision and evidence freshness checks;
- transaction boundaries and rollback;
- TAR persistence and Result observation;
- lifecycle completion; and
- Sync Schedule restoration.

A Client Project contributes domain-specific refresh and activation behavior
through registered, typed contributions. A contribution supplies validated
inputs and semantic effects for an entity or process; it does not own the
Engine's primitive persistence ports, SQL sequence, schedule coordination, or
atomic completion. The contribution is evaluated inside the Engine-owned
command boundary, and the Engine verifies its durable invariants.

Every operator inspection and mutation that depends on reviewed state carries
a revision for the authoritative Sync occurrence. Mutations also identify the
exact polling evidence they reviewed. The Engine rejects stale revisions,
non-current evidence, unresolved review, invalid phases, or a historical run
instead of allowing a presentation layer or contribution to reinterpret the
request against newer state.

For one activation command, the Engine validates the revision, phase, review
state, and snapshot evidence before entering the durable completion sequence.
Inside that sequence, the Engine:

- evaluates the registered Client Project contribution;
- applies its mappings, desired-state, and other approved aggregate effects;
- records the TAR Trigger before its Action set, while its later Result remains
  owned by normal Action Delivery;
- completes the Sync lifecycle state; and
- restores the prior Sync Schedule intent.

These activities obey one transaction and one commit point. A contribution,
invariant, or persistence failure rolls back the aggregate effects, TAR
materialization, lifecycle completion, and schedule restoration together. A
successful command exposes a durable revisioned result; later Action Delivery
may still be pending, fail, or require retry through the normal TAR lifecycle.

Refresh, reconciliation, and activation failures must remain observable under
the failure state and error information of the relevant occurrence. A
contribution failure cannot be converted into a successful zero-change result,
and a completed lifecycle cannot claim that external delivery succeeded before
the Result says that it did. Retry and operator recovery must act on the
persisted failure state rather than infer success from an exception boundary or
reconstruct the operation from caller-side data.

The authoritative extension model is therefore:

1. the Client Project registers a Sync Process Definition, policy, and
   domain-specific contributions;
2. callers submit explicit Engine Sync commands or focused reads; and
3. the Engine applies those commands through its sole Sync Persistence Module
   against the APP Database.

The individual contribution may decide which canonical records, mappings, or
desired projections a process requires. It may not decide whether the
transaction completes, whether stale work is accepted, or whether a failed
outcome is recorded.

### Example scenario: the current Client Project

The `apps/example` workspace is the example Client Project. Its HR-to-Learning
Employee synchronization contributes domain-specific snapshot reconciliation
and Bootstrap activation, including Employee identity, mapping, absence, and
Learning delivery intentions. The Engine still owns the schedule gate,
revision-bearing Bootstrap review commands, atomic activation, TAR records,
failure reporting, and schedule restoration. HR, Learning, and Employee are
therefore concrete contribution values, not Engine lifecycle concepts.

This scenario illustrates the boundary; it does not make the generic lifecycle
depend on that Client Project or its domain.

## Considered alternative: caller-composed persistence

The rejected primary extension model allowed a caller to compose separate
polling, reconciliation, Bootstrap, projection, TAR, and schedule persistence
contracts for one lifecycle command.

That composition is more flexible for the caller, but it exposes the transaction
and ordering protocol as an assembly problem. A caller can accidentally omit a
phase update, write only part of a TAR aggregate, restore a schedule before
completion is durable, skip a revision check, or catch a contribution failure
without recording it. Those failures undermine the guarantees this ADR makes
architectural invariants rather than implementation conventions.

Caller-specific adapters may still exist when they provide compatibility at an
explicit boundary. They must delegate lifecycle authority to the Engine and
cannot become an alternative route that bypasses revision, transaction, TAR, or
failure-recording rules.

## Consequences

- The Engine and Baseline remain generic; domain-specific knowledge enters only
  through registered Client Project contributions.
- Client Projects implement business reconciliation and activation semantics,
  while the Engine owns lifecycle safety and durable coordination.
- The Sync Persistence Module is the sole public persistence seam for Sync
  behavior. Internal database rows and SQL sequencing remain private.
- Revision-bearing commands fail closed when their inspected state, evidence, or
  phase has changed.
- A lifecycle command either commits its contribution, durable outcomes, and
  schedule state together or leaves all of them uncommitted.
- Operators can distinguish durable materialization, pending Action Delivery,
  delivery failure, and lifecycle failure; none is silently represented as
  success.
- The APP Database remains authoritative for mappings, projections, Sync
  occurrence state, TAR, retries, and operator evidence.
- Registration and contribution payloads are validated, but this narrower
  boundary requires Client Projects to express domain effects through supported
  command and contribution shapes instead of arbitrary persistence callbacks.
- Removal of inherited caller-composed contracts is migration context for the
  change represented by #266. It is not a universal prohibition on future
  compatibility adapters that preserve the Engine-owned guarantees.

ADR-0010 remains archived historical evidence for the prior Poll & Sync design
and its concrete Client Project process. This ADR supersedes its generic
architecture and ownership guidance without invalidating unrelated historical
details.

## Related decisions

- [ADR-0001](./0001-trigger-action-result-event-model.md): TAR persistence and
  Trigger Processing boundaries.
- [ADR-0005](./0005-pluggable-multi-system-architecture.md): Planned
  multi-System identity and administration direction distinct from this
  accepted lifecycle.
- [Archived ADR-0010](./archive/0010-poll-and-sync-process.md): historical
  Poll & Sync design; superseded here for generic lifecycle ownership.
- [ADR-0011](./0011-reusable-package-genericity.md): reusable Engine and
  Baseline ownership and Client Project contribution constraints.
