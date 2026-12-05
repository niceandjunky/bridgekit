# Poll & Sync

> **Audience:** Maintainers, product owners, and operators specifying scheduled
> source-to-target synchronization.
>
> **Status:** The Engine-owned Sync lifecycle is Current under
> [ADR-0012](../adr/0012-engine-owned-sync-lifecycle.md). The concrete
> `hr-employees-learning` process is one Client Project contribution. See
> [archived ADR-0010](../adr/archive/0010-poll-and-sync-process.md) for its
> historical design.

## Purpose

Poll & Sync is one end-to-end business process with separate polling,
reconciliation, and Action Delivery phases. The concrete process in this
specification synchronizes all Employee records from HR to Learning daily at 01:00.

The design must:

- prevent a partial or failed poll from acting as a complete snapshot;
- avoid first-run duplicates when the APP mapping ledger is not populated;
- preserve the existing Trigger -> Action -> Result lifecycle;
- isolate ambiguous identities for review without blocking unrelated records;
- support recovery after process or worker restarts;
- make desired state, delivered state, and destination-specific delivery independent.

## Domain objects

### Sync Process Definition

A versioned code declaration that binds:

- source System and Polling Driver;
- target System and Action Delivery capability;
- Canonical Entity Definition;
- source external-ID field;
- identity and transfer field projections;
- source authority policy;
- matching policy;
- target ownership policy;
- schedule definition;
- empty-snapshot and deletion policies;
- Sync Log retention policy.

Example identity:

```text
name: hr-employees-learning
sourceSystem: hr
targetSystem: learning
entity: Employee
sourceRecordIdField: id
```

Definitions are registered configuration. They are not inferred from table names or
the presence of a driver.

### Sync Schedule

Persisted state for a registered recurrence:

```text
process_name
enabled
time_zone
last_occurrence_at
next_due_at
active_run_id
lease_owner
lease_expires_at
```

Supported definitions are:

- hourly at a specified minute;
- daily at a specified local wall-clock time;
- an explicit IANA time zone.

Durations such as `21600000` are not used as business recurrence definitions.

### Sync Run

One immutable logical occurrence identified by
`(process_name, scheduled_occurrence_at)`. It contains phase state, Trigger ID,
snapshot references, reconciliation result, Action aggregate, attempts, and
timestamps.

Representative phases:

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

Bootstrap adds a separate gated state:

```text
BOOTSTRAPPING
AWAITING_REVIEW
AWAITING_ACTIVATION
ACTIVATING
```

Exact persistence values are migration-level details; transitions must preserve the
above meaning.

## Scheduling contract

1. At startup, register each declared Sync Process Definition.
2. Create missing schedule state and calculate the first boundary strictly after the
   current time.
3. Atomically claim a due or overdue schedule across service instances.
4. In the same transaction, create or reuse the occurrence's Trigger and Sync Run.
5. Advance `next_due_at` on the durable claim. Crash recovery resumes the leased run
   rather than creating a duplicate occurrence.
6. Only one active run is allowed for a schedule.
7. Missed slots coalesce to one run for the latest overdue occurrence.
8. Retryable failures retain the occurrence and retry budget. Terminal or exhausted
   failures preserve the failed run but do not block the next future schedule.

For daylight-saving transitions, a nonexistent local wall time runs at the next valid
instant. A repeated wall time runs once at its first occurrence. The UTC boundary used
for idempotency is persisted.

Operators may disable, enable, or request a run-now occurrence. A manual run still
uses the uniqueness and lease rules above.

## Bootstrap

Bootstrap exists to populate and verify the mapping ledger before the first real
sync. A process registration must not enter normal recurrence until bootstrap is
activated.

The supported inspect, refresh, review/classify, and apply procedure is defined
in the [Sync Bootstrap operator lifecycle](./runtime.md#sync-bootstrap-operator-review).
This guide describes the reconciliation design; it does not replace that
operator procedure with direct persistence steps.

Registration persists the Sync Schedule and the first future normal occurrence but
keeps normal claiming disabled. An operator or initialization command starts the
bootstrap run-now occurrence; automatic recurrence begins only at the activation
gate.

### Bootstrap inputs

Bootstrap acquires:

1. one complete HR Employee snapshot;
2. one complete Learning Employee snapshot.

Each side uses a Polling Driver and Poll Mapper. The Learning capability is
bootstrap-only for the first release; normal runs do not poll Learning.

### Reconciliation outcomes

| Outcome | Bootstrap behavior |
| --- | --- |
| Unique full match, no active conflict | Create or confirm HR and Learning mappings automatically |
| Partial or one-to-many/many-to-one candidate match | Create a manual-review case; no Action |
| Duplicate identity evidence within either complete snapshot | Create a manual-review case; no Action for the candidate component |
| Existing active mappings conflict | Create a manual-review case; no automatic replacement |
| HR record with no Learning candidate | Create a planned `CREATE` |
| Learning record with no HR candidate | Default to `UNMANAGED`; `DEACTIVATE` requires explicit exclusive-ownership policy |
| Record violates target-required contract data | Create a review case for that candidate |

HR external ID identifies a source record. Cross-system matching uses the declared
Employee Identity Fields as alternatives: normalized `employeeId`, normalized
email, or the normalized first-name/last-name pair may establish a full match.
Any populated common Identity Field that disagrees creates a conflict. Empty
values do not match or conflict. Duplicate `employeeId`, email, or name-pair
evidence inside either snapshot is ambiguous. These safeguards apply identically
to first-run bootstrap and reconciliation of retained candidate evidence.

### Dry-run and approval

Bootstrap produces a report containing:

- automatic full matches;
- planned creates, updates, and deactivations;
- HR-only and Learning-only records;
- unmanaged Learning candidates;
- partial, ambiguous, and mapping-conflict cases;
- records excluded by contract validation.

Operators may approve individual mappings and classifications. Final activation
requires:

- no unresolved ambiguous HR candidate;
- every HR record mapped or explicitly accepted as a planned create;
- Learning-only records resolved according to the target ownership policy;
- approval tied to the exact HR and Learning snapshot versions;
- refreshed evidence within the configured bootstrap maximum age.

Any changed or refreshed snapshot invalidates affected approvals. Stable identity
decisions may survive recalculation, but transfer projections and Action payloads
must be recomputed.

On activation, the approved delta is persisted and delivered through normal TAR
Actions. Unchanged mapped records produce no Action.

### Candidate inventory

Unmapped Learning records remain as durable, stale-labelled candidate evidence.
They contain normalized identity fields and Learning external ID, not a claim that
the target record still exists.

Normal HR reconciliation checks this inventory before deciding to create:

1. no active Learning mapping;
2. unique full match in candidate inventory -> reuse and map;
3. partial/ambiguous candidate -> manual review;
4. no candidate -> create.

Operators can refresh the bootstrap Learning inventory. A refreshed target snapshot
recalculates only affected candidate evidence and review cases.

## Normal Sync Run

After activation, normal runs follow this sequence:

1. **Schedule and Trigger:** create or resume one Sync Run for the occurrence.
2. **Poll HR:** validate and persist a complete Employee snapshot.
3. **Materialize source state:** create, update, reactivate, or mark HR records
   absent using HR external IDs and APP canonical identities.
4. **Reconcile:** compute desired Learning projections and compare them with
   delivered projections and active mappings.
5. **Plan Actions:** create one destination Action for each actual desired-state
   difference, including dependency metadata.
6. **Commit Action set:** atomically persist APP source-side changes and the complete
   valid Action set, or none.
7. **Deliver Actions:** use the existing independent Action Delivery Worker.
8. **Finalize delivery state:** update target mapping and delivered projection only
   after success.
9. **Complete run:** aggregate all Actions, review cases, and terminal outcomes.

## Poll and Sync Log contract

Polling is unfiltered. Pagination is a Polling Driver detail; it does not make the
snapshot partial.

One generic Sync Log row contains:

- Sync Run and Poll Run identity;
- source System and Canonical Entity Definition;
- source external ID;
- normalized identity projections;
- transfer projection;
- validated source representation;
- observation/version metadata when available;
- created timestamp.

The runtime must enforce:

- unique external ID within a Poll Run snapshot;
- all records and pages valid before the Poll Run becomes complete;
- rollback/no completion on transport, schema, or pagination failure;
- explicit rejection of an authoritative empty snapshot unless `allowEmptySnapshot`
  is true for the process;
- no reconciliation from an incomplete or collecting Poll Run.

For scale, records may be inserted while a run is collecting, but consumers must
treat only the final `COMPLETE` marker as the snapshot publication boundary.

## Reconciliation policy

### Authoritative presence

A complete HR snapshot is authoritative for Employee lifecycle and presence:

- a new HR external ID materializes or reuses a canonical APP Employee;
- an existing HR external ID updates the desired projection;
- the same external ID reappearing after absence reactivates the canonical
  relationship rather than creating a new identity;
- absence affects only APP identities represented in HR by a prior successful
  snapshot;
- no APP deletion is finalized before the corresponding Learning Action succeeds.

### Create, update, and no-op

- HR record without active Learning mapping and no inventory candidate: create;
- active Learning mapping plus a changed desired projection: update;
- desired equals last successfully delivered projection: no Action;
- HR absence plus active Learning mapping: deactivate;
- HR absence with no target mapping: no target Action, then lifecycle finalization.

### Target lifecycle

The Learning mapping records the Learning-returned generated System Record ID,
which need not equal either the HR generated `id` or the business `employeeId`.
The HR and Learning generated IDs address only their respective records. Employee
`employeeId` remains a normalized Identity Field in the desired projection and is
never used as a System Mapping key.

During upgrades, a completed source snapshot retains an active legacy business-key
mapping long enough for reconciliation to resolve and atomically rekey it to the
generated HR `id`. Unmatched legacy keys remain subject to normal archival policy.

If an update target is missing, create a manual-review case; do not create a
replacement automatically. If a deactivate target is already missing, treat the
desired absence as satisfied and archive the mapping idempotently.

### Deactivation ordering

For absent HR records:

1. mark source absence in the completed snapshot and APP reconciliation plan;
2. retain active source identity and target mapping while delivery is pending;
3. deliver Learning deactivation;
4. after success, archive the target mapping, update delivered absence, archive the
   HR relation, and soft-delete the APP Employee according to remaining role/mapping
   policy.

Use distinct lifecycle terms for these effects. “Delete” is not a sufficient
business or audit description.

## Actions and dependencies

Actions use the existing namespaced operation contract. The initial concrete
operations are:

- `learning.createEmployee`;
- `learning.updateEmployee`;
- `learning.deactivateEmployee` (new required capability).

Learning Actions use stable target IDs, deterministic Action indexes, and immutable
payloads. Their identities derive from Sync Run, canonical identity, target System,
and operation, with ordering independent of API page order.

Manager relationships require explicit Action dependencies:

- manager create/delivery and mapping persistence must succeed first;
- reports depending on a new manager are then eligible;
- a missing non-empty manager reference is a candidate-level review case;
- only an explicitly blank/null manager field clears an existing relationship.

Action dependencies do not move transport execution into reconciliation. They only
constrain the existing Action Delivery claims.

### Desired-generation rules

A superseded `PENDING` Action becomes terminally `SUPERSEDED` and is not delivered.
Its immutable payload remains auditable. An in-flight or ambiguous Action is allowed
to settle; the newer generation is then delivered if it remains the latest desired
state.

`SUPERSEDED` is a terminal non-delivery outcome, distinct from delivery failure.

## Webhook and polling concurrency

HR webhook events and Sync Runs share canonical identity and desired/delivered
projections. The platform must provide an identity-scoped lock or optimistic version
check so older input cannot regress newer state.

Prefer a source `version` or `updatedAt`:

- persist the ordering kind explicitly as `integer` or `timestamp`;
- derive the kind from the source field, not from the shape of its value;
- reject writes older than the current source observation;
- preserve the source ordering value with the Action lineage;
- allow a newer observation to supersede undelivered older work.

An established ordering kind does not change for the same source record.
Malformed version fields fail validation, and an untyped legacy
`sourceVersion` is treated as unversioned rather than compared heuristically.
Opaque source versions require an explicit comparator before they can
participate in generation ordering.

If HR cannot provide a version, complete HR snapshots explicitly adopt the weaker
policy that a later successfully completed snapshot supersedes earlier observations.
The process must document that it cannot guarantee causal ordering from observation
arrival alone.

## Failures and run result

### Poll failure

A failed or incomplete Poll Run:

- publishes no complete snapshot;
- creates no reconciliation delta;
- produces no deactivation Action;
- remains retryable while below the Poll Run attempt cap;
- ends `FAILED` at terminal/exhausted failure.

### Candidate failure

A complete snapshot can contain a record that cannot satisfy the target contract or
requires manual review. That candidate emits no Action and the run ends `PARTIAL`;
unrelated valid candidates continue.

### Reconciliation failure

Transformation or persistence failure while constructing the Action set rolls back
the entire Action-set/source-materialization transaction. Retry uses the same
occurrence.

### Delivery failure

Action retry behavior remains governed by the existing Action Delivery policy:

- target state and delivered projection advance only on success;
- ambiguous delivery uses the stable idempotency key;
- target-mapping persistence retries without redelivery after known success;
- exhausted Actions make the Sync Run `PARTIAL` or `FAILED`;
- the durable Trigger and Action payloads are never recreated merely to retry.

## Manual review

A review case persists:

- Sync Run and Sync Log references;
- canonical/external candidate IDs;
- matching evidence and normalized values;
- conflict reason;
- proposed mapping/classification and target Action;
- reviewer, decision, reason, and timestamps.

The first release uses deliberate APP Database queries rather than a management API
or UI. After a decision, reconciliation reruns against the latest complete retained
snapshot and emits normal Actions when eligible.

## Concrete process: `hr-employees-learning`

```text
process: hr-employees-learning
source: HR
target: Learning
entity: Employee
schedule: daily 01:00
time zone: explicit IANA zone; UTC unless the business selects another
initial state: BOOTSTRAPPING
normal target polling: none
empty HR snapshot: rejected by default
Learning-only policy: UNMANAGED
```

The Poll Mapper must retain the declared HR/Learning Employee fields:

- HR external ID;
- first name;
- last name;
- email;
- department;
- start date;
- manager external ID.

Learning-required create fields are enforced per candidate. First name, last name,
and email are required by the Current Learning operation even though they remain
optional in the HR source contract.

## Retention and cleanup

Sync Runs, Poll Runs, and Sync Logs use a polling-specific retention policy. Cleanup:

- always retains the latest complete snapshot needed by the process;
- retains snapshots referenced by pending Actions or unresolved review cases;
- retains approved bootstrap candidate evidence while it can participate in
  matching;
- deletes only terminal, unreferenced, expired history;
- never uses age alone when a durable relationship still references the snapshot.

Desired and delivered projections live outside disposable Sync Log payload history.
Raw employee payloads are never emitted in normal operational logs.

## Observability and operation

The initial operator surfaces are the health/log output and APP Database:

- registered schedule and next due time;
- active phase, lease, and attempts;
- snapshot record counts and completeness;
- reconciliation counts and policy outcome;
- pending, successful, failed, ambiguous, and superseded Actions;
- unresolved and oldest manual-review case;
- bootstrap approval and snapshot versions.

See the [APP Database query guide](./database-queries.md) and invoke it through
[`scripts/query-buffer.sh`](../../scripts/query-buffer.sh).

## Acceptance scenarios

The first implementation must prove:

1. first-run complete HR and Learning bootstrap without duplicate creation;
2. unique full matches map automatically but create no delivered Action pre-approval;
3. partial and ambiguous matches block only their candidates;
4. HR-only records become explicit planned creates;
5. Learning-only records remain unmanaged under the initial policy;
6. approval cannot use stale snapshot versions;
7. unchanged records produce zero Actions;
8. field changes produce one update per actual desired difference;
9. manager and report introduced in one snapshot respect Action dependencies;
10. HR absence deactivates Learning only after complete-snapshot validation;
11. Learning deletion-not-found is idempotent success;
12. reappearance reuses canonical/source identity;
13. invalid/partial/duplicate-page snapshots fail closed;
14. source outage creates no absence or Action;
15. ambiguous delivery is retried with the same idempotency key;
16. restart is safe during schedule claim, polling, reconciliation, activation, and
    delivery;
17. superseded pending Actions are not delivered;
18. retention preserves referenced snapshots and candidate evidence;
19. manual review can be resolved without repolling when the snapshot is retained.

## Out of scope

- source filtering such as “updated since” or status filters;
- routine target polling after bootstrap;
- historical/bulk backfill before the first future scheduled occurrence;
- automatic conflict resolution;
- graphical review/management UI;
- APP database drivers beyond SQLite;
- a guarantee of external target read consistency after bootstrap unless a future
  routine target-reconciliation capability is enabled.
