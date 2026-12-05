# ADR-0010: Poll & Sync as a Gated Reconciliation Process

> **Status:** Superseded and archived
> **Date:** 2026-11-29  
> **Authors:** @niceandjunky
> **Superseded by:** [ADR-0012](../0012-engine-owned-sync-lifecycle.md)

> **Archive notice:** This record preserves the original concrete HR Employee
> process decision as historical context. ADR-0012 supersedes its generic Sync
> lifecycle architecture and ownership guidance.

Bridgekit needs a scheduled synchronization model that can process complete external
snapshots without allowing a partial poll, an initial empty mapping ledger, or
ambiguous identity matches to create destructive destination work. Treating polling,
reconciliation, and delivery as one long database operation would also make recovery
unclear and would blur the existing TAR lifecycle.

Decisions:

- A Sync Process Definition declares the source, target, entity, fields, authority,
  matching, schedule, safety, and lifecycle policies. A Sync Schedule persists
  recurrence state and creates one idempotent Sync Run for each scheduled occurrence.
- The Sync Run is an operational orchestration root with a scheduled Trigger. A
  dedicated Sync Worker advances durable Poll Run, Reconciliation Run, and Action
  preparation phases; the existing Action Delivery Worker remains unchanged.
- A complete Poll Run is the only input eligible for absence reconciliation. Invalid
  records, failed pagination, duplicate external IDs, and disallowed empty snapshots
  fail closed. Sync Logs are generic and scoped by system, entity, and run.
- New process registrations begin in Sync Bootstrap. Bootstrap polls both source
  and target, creates only safe one-to-one mappings and review cases, and presents a
  dry-run create/update/deactivate plan. No Actions are delivered until exact
  snapshot versions are approved. Bootstrap target records without an HR match are
  unmanaged by default and remain as stale-labelled candidate evidence.
- Reconciliation atomically persists the source-side APP projection and the complete
  validated Action set. Existing target state is updated only after successful
  delivery. Obsolete undelivered Actions are terminally superseded rather than
  mutated; in-flight work settles before a corrective generation is delivered.
- Initial `hr-employees-learning` coverage is HR -> Learning with create, update, and
  explicit Learning deactivation. It runs daily at 01:00 in a declared IANA zone,
  defaults to UTC, supports manager Action dependencies, and does not poll Learning
  during normal operation.

## Alternatives rejected

- Running the first daily poll directly would duplicate existing Learning employees
  until mappings are complete.
- Treating every non-matching source record as new would conflate no candidate,
  partial match, and conflicting match.
- Polling the target on every run would make the source-to-target process depend on
  unrelated target availability and would still not solve target drift caused by
  external manual changes without a separate reconciliation policy.
- Making source absence immediately delete APP records would destroy the recovery
  link when target deletion fails.

## Consequences

Scheduled input is part of the TAR vocabulary even though it is internally
initiated. Polling and reconciliation need their own persistence, leases, attempts,
phase state, and retention because Action Delivery retry semantics alone are
insufficient. The design requires a bootstrap Learning reader, a
`learning.deactivateEmployee` operation, stale-generation handling, Action
dependencies, and operator review evidence. Source filtering, routine target
polling, a review UI, historical backfill, and APP database drivers beyond SQLite
remain out of scope.

The detailed design contract is in
[Poll & Sync](../../technical/polling-and-sync.md).
