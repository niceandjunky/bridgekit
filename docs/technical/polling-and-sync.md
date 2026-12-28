# Poll and Sync Lifecycle

> **Audience:** Engineers and operators working with registered synchronization
> processes.
>
> **Status:** Current. The generic lifecycle is Engine-owned under
> [ADR-0012](../adr/0012-engine-owned-sync-lifecycle.md).

This guide describes the running generic Sync lifecycle. A Client Project
contributes a registered process and domain behavior; the Engine owns durable
occurrence creation, lifecycle coordination, persistence, schedule claims,
Bootstrap gates, TAR ordering, and failure reporting.

The process name, Systems, Canonical Entity Definition, transfer policy, and
schedule are contribution values. They are not Engine domain concepts.

Polling Drivers acquire raw records; Poll Mappers normalize those records into
Engine Polling Records. A Driver result is a Polling Page: its records may
remain Source-System-specific, and its optional checkpoint and Normalized
Polling Diagnostic cross the seam without transferring lifecycle ownership.

The Client Project steps for defining snapshots, identity, reconciliation,
Bootstrap, and delivery are in the generated
[Sync Job extension guide](../client-project/common/docs/technical/sync-jobs.md).

## Main objects

### Sync Process Definition

A Client Project registers a named process with:

- a Source System and Polling Driver;
- a Destination System and Action Delivery capability;
- a Canonical Entity Definition;
- a Sync recurrence and IANA time zone;
- identity, desired-state, and reconciliation contributions;
- an empty-snapshot policy;
- optional Sync Bootstrap behavior and policy.

The process name is required by every operator command. Registration never
infers a process from a table name or a configured domain driver.

### Sync Schedule

The persisted Sync Schedule records the authoritative recurrence, enabled
intent, intent revision, next recurrence boundary, active Sync Run, Bootstrap
policy, and claim lease fields.

Current recurrence shapes are:

- hourly at a specified minute;
- daily at a specified local time;
- an explicit IANA time zone.

At registration, the Engine creates missing schedule state and calculates a
future boundary. Re-registration preserves persisted recurrence, time zone, and
operator enablement, then reconciles a changed Bootstrap policy without
duplicating the occurrence. Recurrence changes use a revision-checked Sync
Persistence command; stale intent cannot overwrite newer operator edits.

### Sync Run

A Sync Run is the durable logical occurrence for one process and occurrence
timestamp. A scheduled claim and a manual `run-now` request both create a Sync
Run and its Trigger through the same Engine persistence rules.

Typical phases are:

```text
PENDING_POLL
POLLING
POLL_COMPLETE
RECONCILING
ACTIONS_READY
DELIVERING
COMPLETE
PARTIAL
FAILED
```

Bootstrap can instead use:

```text
BOOTSTRAPPING
AWAITING_REVIEW
AWAITING_ACTIVATION
ACTIVATING
```

Do not infer phase completion from a CLI exit code or from the existence of a
worker lease. The Sync Run row and its Actions/Results remain authoritative.

### Poll Run and Sync Log

A Poll Run represents one complete source snapshot attempt. Only a completed
Poll Run can publish records to reconciliation. Polling is unfiltered; pagination
is a driver detail, not a partial-snapshot boundary.

The Example HR source uses `HR_CONNECTION_TYPE` as its only selector. A trimmed
`sqlite` selection resolves `HR_CONNECTION_STRING` from the process working
directory; a trimmed `api` selection uses the normalized `HR_API_URL` and
`HR_API_TOKEN` to compose the Core Software v2 Polling Driver. A blank selector
leaves HR unconfigured. The Client does not infer a source branch from populated
inactive variables.

Completion does not imply stronger snapshot isolation than the selected Source
System provides. The example Core Software v2 HR Driver performs an eventual
keyset scan ordered by `id`: inserts with greater IDs can enter before the
terminal empty probe, while updates or deletions after a page was staged may
remain stale until a later Poll Run. A full page is never terminal; the Driver
must complete the empty probe before the Engine can publish the scan.

Sync Log rows retain one generic record's polling identity, normalized identity
projection, transfer projection, reconciliation state, and source representation
needed by the process. Raw payloads are not operator output.

### Reconciliation Run

A Reconciliation Run is one durable comparison of complete snapshot records or
current identity evidence. It records the Source System, Destination System,
Canonical Entity Definition, aggregate match and unmapped counts, manual-review
count, status, and whether the registered policy was satisfied. Its semantic
result feeds the Action plan for the enclosing Sync Run; it does not deliver
Actions.

## Schedule operation

### Worker claim

The Sync Schedule Worker makes one cohesive advancement call for each
definition. That operation:

1. evaluates persisted schedule intent, due state, and the Bootstrap gate;
2. atomically claims or resumes one due occurrence;
3. strictly fences a renewable owner lease;
4. advances polling through the internal phase and reconciliation boundary;
5. returns a typed idle, gated, downstream-active, lease-lost, retry-released,
   or `ACTIONS_READY` outcome.

Only one active Sync Run may belong to one schedule. Missed recurrence slots
coalesce to one latest overdue occurrence. An expired claim resumes the same
durable occurrence rather than inventing a duplicate.

Claim, heartbeat, phase, completion, and retry-release methods are private to
the cohesive schedule operation. Client Projects and Sync Persistence consumers
cannot compose a second lifecycle.

Enable and disable express operator schedule intent. A `required-once`
Bootstrap policy still blocks claims until Bootstrap succeeds, regardless of
enabled intent. An active Bootstrap Run blocks claims independently while it is
in progress.

Sync Persistence exposes a revision-gated recurrence edit. The command validates
the recurrence and IANA time zone, rejects stale schedule revisions before
mutation, and recalculates the future `next_due_at` boundary from command time.
An edit advances schedule intent without changing an active Sync Run or its
Trigger.

### Durable run-now request

`sync schedule run-now` is a durable request operation. It records a manual
occurrence and returns the Sync Run and Trigger identifiers after acceptance.

That return proves only that the request was accepted. The command:

- does not take a worker lease;
- does not poll the Source System;
- does not reconcile desired state;
- does not deliver an Action;
- does not wait for Sync Run completion.

The command fails without changing state when the schedule is disabled,
Bootstrap-gated, missing, or already has an active run. The worker claims the
accepted run later. Use [the CLI reference](./cli-commands.md#schedule-run-now)
for invocation and [read-only queries](./database-queries.md#sync-schedule-and-sync-run)
for progress.

## Sync Run lifecycle

After a worker claims an occurrence:

1. **Poll:** fetch and validate the complete source snapshot.
2. **Publish:** mark the Poll Run complete only after all records and pages are
   valid.
3. **Materialize:** apply source-presence and APP identity effects through the
   Client Project contribution.
4. **Reconcile:** compare desired and delivered state and account for active
   System Mappings and review cases.
5. **Plan:** create the complete valid destination Action set.
6. **Persist TAR:** record the Trigger before its complete Action set, in the
   Engine-owned transaction boundary.
7. **Handoff:** leave the occurrence in `ACTIONS_READY` and release schedule
   ownership to independent downstream processing.
8. **Deliver:** allow the independent Action Delivery Worker to claim eligible
   Actions.
9. **Complete:** aggregate Actions, review outcomes, and terminal failures into
   `COMPLETE`, `PARTIAL`, or `FAILED`.

Polling, schema, pagination, or transport failure never publishes an incomplete
snapshot and never produces absence Actions. Reconciliation failure rolls back
the incomplete Action set. Candidate-specific validation or identity problems
can remain review cases while unrelated valid candidates continue.

## Sync Bootstrap

Sync Bootstrap exists when a process must establish and verify mapping state
before normal recurrence. A `required-once` schedule remains gated until an
approved Bootstrap Run succeeds.

Bootstrap uses a source Poll Run and a Destination Poll Run. The Client Project
contribution produces generic outcome categories:

| Outcome | Durable meaning |
| --- | --- |
| Automatic match | Identity evidence maps without manual review |
| Planned create | The Source record has no Destination match |
| Unmanaged | A Destination-only record remains outside this process |
| Pending manual review | Ambiguous, partial, conflicting, or invalid identity evidence needs a decision |

Operators inspect the selected run and current cases, refresh one snapshot when
needed, then approve, reject, or classify exact System Record ID pairings.
`bootstrap status` remains the non-blocking observation command while an
accepted Bootstrap Run is `BOOTSTRAPPING`. During that phase the command
explains that an existing worker owns polling, provides the exact inspection
command for the same run, and names the expected review-ready or terminal
phases. The CLI neither polls inline nor restarts polling when inspected.

Cases remain individual System-perspective records, but records connected by
the same logical Source-to-Destination candidate relationship share a stable
`caseGroupId`. One exact pairing decision can therefore resolve multiple linked
cases; review output reports `resolvedCaseCount` explicitly. Each review case
also exposes role-aware pairings with explicit Source and Destination System
Record IDs, while a Destination-only case has no invented Source pairing.
Operators still review exact candidate pairings and must not interpret group
membership as an automatic approval.

Every decision carries:

- the current Bootstrap Run identity;
- the exact source and target snapshot IDs;
- the revision check;
- a reviewer identity;
- a non-blank reason.

The Operator Service always submits a revision from its authoritative
inspection. An operator can pass `--revision` to tie that service call to an
earlier displayed inspection; without it, the service inspects immediately
before the mutation. The Engine rejects stale revision, historical run, changed
snapshot evidence, invalid phase, or unresolved cases. A refresh can invalidate
affected prior decisions when identity evidence or transfer proposals changed.

Activation requires explicit `--confirm` and the exact reviewed snapshot pair.
The Engine evaluates the Client Project activation contribution in one durable
transaction, then records the Trigger before Actions and restores the prior
schedule intent. A successful command confirms durable activation, not completed
external delivery. After activation, `bootstrap status` summarizes the durable
Trigger, total Action count, `pending`/`processing`/`success`/`failed` Action
counts, and aggregate delivery status. Operators can follow the same run from
persisted `PENDING` delivery to terminal `SUCCESS` or `FAILED` without editing
or replaying TAR state. Worker retry and recovery remain Engine-owned.

Follow the [CLI workflow and exact options](./cli-commands.md#bootstrap-commands).
Do not perform Bootstrap review or activation with SQL.

## Reconciliation and Action Delivery

Reconciliation compares desired state with the last successfully delivered
state:

- changed desired state can produce a destination Action;
- equal desired and delivered state produces no Action;
- an unmapped or new Source record follows the registered create/match policy;
- source absence follows the registered target lifecycle policy;
- unresolved identity conflict produces no Action for that candidate.

Each Action is independently durable and owns its dependency metadata, stable
idempotency key, delivery attempts, retry state, and Result. Reconciliation
does not call a destination directly.

Action Delivery:

1. claims an eligible Action;
2. records a delivery attempt;
3. resolves the registered Action Delivery Driver;
4. persists a transport-neutral Result;
5. updates mappings or delivered projections only on successful semantics;
6. retries retryable and ambiguous outcomes through the normal worker policy.

Pending, ambiguous, retryable, or failed Actions remain authoritative TAR
history. There is no CLI force, replay, worker-bypass, or direct status-edit
operation.

## Concurrency and generations

Webhook observations and Sync snapshots can share the same APP identity.
Registered source ordering policy prevents stale observations from regressing
current desired state.

If a source supplies a comparable version or timestamp, the Engine preserves
and compares that declared ordering kind. Malformed ordering values fail
validation. Without source ordering, a later successfully completed snapshot
supersedes earlier observations, but this does not prove causal ordering by
arrival time alone.

A newer desired generation supersedes only Actions that are still eligible for
supersession. In-flight or ambiguous Actions settle through their existing
Result; a later generation is delivered only if it remains desired.

## Failure and recovery

| Failure boundary | Current behavior |
| --- | --- |
| Poll transport, schema, duplicate ID, or pagination failure | Do not publish a complete snapshot or produce absence Actions |
| Candidate validation or manual-review requirement | Emit no Action for that candidate; unrelated valid candidates can continue |
| Action-set reconciliation or persistence failure | Roll back the incomplete aggregate and retain the occurrence for retry/failure reporting |
| Retryable delivery failure | Retain the immutable Action and retry with the same idempotency key |
| Ambiguous delivery | Reuse the Action identity and require safe destination retry semantics |
| Known success with later mapping persistence failure | Retry mapping persistence without redelivering the destination call |
| Worker crash or expired claim lease | Resume or retry the durable occurrence or Action through worker ownership |

Terminal and exhausted runs retain their audit state; they do not silently
become success. A future scheduled recurrence can proceed unless another active
run or Bootstrap gate blocks it.

Retryable Polling and Action Delivery attempts persist a UTC release deadline.
Normalized server or vendor hints are authoritative up to the 24-hour cap;
otherwise exponential fallback starts at one second with at most 20% jitter.
An early worker claim observes the persisted deadline and does not call the
selected Driver or transport.
Drivers provide retry hints, but the Engine exclusively schedules durable
retries and stages checkpoints. A Client Project therefore supplies acquisition
and normalization behavior without composing Poll Run persistence or a second
retry loop.

## Concrete example: Employees from HR to Learning

The example Client Project registers `hr-employees-learning` as an
`Employees from HR to Learning` process. This scenario is illustrative, not a
requirement of the Engine.

Current example values:

```text
process: hr-employees-learning
source: HR
destination: Learning
entity: Employee
schedule: daily at 01:00 UTC
bootstrap policy: required-once
normal destination polling: none
empty HR snapshot: rejected unless explicitly configured otherwise
destination-only policy: UNMANAGED
```

Bootstrap compares complete HR and Learning Employee snapshots. Automatic
matches create or confirm mappings without delivery, unmatched HR records can
be planned creates, and unresolved evidence remains reviewable. After
activation, normal runs use a complete HR snapshot, plan Learning Actions from
desired-state differences, and deliver through the normal TAR worker.

The generated HR and Learning record IDs remain System Record IDs. A business
Employee number is identity evidence, not a System Mapping key.

Manager dependencies, Employee activation, deactivation, and concrete field
contracts belong to this Client Project. See the
[example Client Project guide](../../apps/example/README.md).

## Current limitations

- There is no management UI or general mutation API for Sync state.
- There is no operator force, replay, lease-claim, or status-edit command.
- SQLite, PostgreSQL 16, MySQL 8.0, and MariaDB 10.11 support the Current
  lifecycle.
- The generic Engine does not promise a specific external domain, field set,
  ownership policy, or target consistency model.
- The example process has no routine Destination polling after Bootstrap.
