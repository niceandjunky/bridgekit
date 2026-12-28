# Bridgekit Glossary

> **Audience:** Contributors and agents who need the canonical Bridgekit vocabulary.
>
> This glossary owns domain definitions and avoided terminology. Runtime contracts, code shapes, schemas, and operations belong in the [technical documentation](./docs/technical/runtime.md); decisions belong in the [ADR index](./docs/adr/README.md).

## Core Concepts

### Bridgekit Engine

The reusable Bridgekit runtime responsible for hosting, lifecycle
orchestration, persistence, public extension contracts, scheduling, delivery,
and retry behavior. Together with the Engine Baseline, it may expose generic
domain-shaped contracts but contains no declaration, value, branch, example,
fixture, import, or diagnostic for a particular Client Project, business domain,
System, Canonical Entity, Event Type, vendor, or client environment.

The Engine starts and stops the standard HTTP and background-work runtimes and
exposes their lifecycle through Engine-owned contracts. The standard
Fastify/Bree adapter is Engine-owned and composed explicitly by the Client
Project; Client Projects contribute integrations rather than framework
resources, raw routes, or scheduler jobs.

### Client Project

A project that supplies configuration and contributions that specialise the
Bridgekit Engine for one organisation's business integrations. It does not own
the Engine's standard HTTP or background-worker lifecycle.

### Integration Definition

The client-owned declaration of one or more business integrations. It may
compose System Definitions, System Connections, Canonical Entity Definitions,
Event and Action contracts, Adapters, Sync Process Definitions, and
vendor-specific Action Delivery Drivers.

_Avoid:_ Business Rules as the package-boundary term. It is useful only as
informal shorthand because it does not distinguish declarative policy from
translation, transport, or runtime configuration.

### Engine Configuration

The complete validated input used to construct a Bridgekit Engine instance. It
separates Engine runtime policy, APP Database configuration, external System
Connections, and an Integration Definition.

### APP Database Configuration

The Engine runtime settings that locate and configure the authoritative TAR and
mapping store. APP Database configuration is not an external System Connection.

### Trigger

An immutable input occurrence from which zero or more Actions may be produced. A
Trigger may originate from an external source event or a registered schedule and
retains the source, occurrence identity, and validated input needed to reconstruct
its lineage.

### Webhook Acceptance

The durable decision to admit a validated webhook occurrence as a new Trigger or
recognize that occurrence as a duplicate. Acceptance decides occurrence
ownership once; duplicate detection and Trigger creation are effects of that
decision, not separate steps that callers coordinate.

### Action

A durable, destination-specific work unit produced by an Adapter from one Trigger. Each Action owns its delivery state, delivery attempts, and retry policy independently of the Trigger and other Actions.

### Adapter

A domain translation that prepares required identity references and deterministically converts one Trigger into a destination Action. Adapters do not own delivery, retry orchestration, or TAR persistence.

### System Connection

One validated, serializable runtime configuration for a named external System.
A connection records its selected Connection Type and only the resolved
credentials or database path required by that branch. External System
Connections are optional; an unavailable destination produces an explicit
Action Delivery failure. Live database or HTTP handles are created by
registered factories rather than stored in Engine Configuration.

### System Definition

The stable Bridgekit registration of a System's machine name, label, role, and enabled state. Transport credentials and data contracts are related configuration, not properties that identify the System.

### Connection Type

The selected transport or storage capability for a System Connection. Database
connection types select a SQLite, MySQL, MariaDB, or PostgreSQL contract;
Action Delivery may also select `api`. `postgresql` is an input alias for the
canonical `postgres` type.

### Database Dialect

The canonical SQL and normalization family used after Connection Type
validation. It identifies the database behavior a Driver or persistence
component observes without exposing a vendor client.

### Database Adapter

The asynchronous session boundary that opens one validated database connection,
executes caller-owned SQL, manages transactions and health, and closes its pool
or client. It owns transport concerns, not an external schema or business query.

### Action Delivery Driver

A transport-specific implementation that executes one destination Action for a
System and Connection Type. Drivers return transport-neutral outcomes; they do
not construct Actions or own retry orchestration.

### TAR (Trigger-Action-Result)

The audit model for one integration:

1. **Trigger** records the immutable input occurrence.
2. **Action** records each durable destination operation.
3. **Result** records each Action's current delivery outcome and retry state.

The APP Database is the authoritative TAR store. One Trigger can have zero or more Actions, and each Action owns its Result and attempt history.

### Registry

The canonical map used to discover Adapters. Registry keys combine source system, event type, and destination system.

### Source System

An external business system that supplies events to Bridgekit.

### Destination System

An external business system that receives an Action.

_Avoid:_ Target System in canonical Bridgekit documentation.

### Event Type

The category of a source event that helps select a registered Adapter.

### Source ID

The source system's unique identifier for an event. Bridgekit uses the source system and Source ID together for deduplication; the same ID from a different source system is a different event.

### Vendor Mapping

Documentation that maps a generic Bridgekit domain name to the external vendor implementing it. Integrations use generic domains so a vendor replacement does not rename the domain concept.

## Resilience and Operations

### APP Database

The authoritative Bridgekit store for Triggers, Actions, Results, mappings, retry metadata, and operational history.

_Avoid:_ local fallback, buffer, Core replica, shipping store.

APP persistence access and Client Project-owned external database driver
access are the allowed direct-SQL ownership boundaries. Baseline Database
Sessions supply reusable execution, pooling, TLS, transactions, normalization,
health, and shutdown without owning external queries or schemas. Higher-level
Adapters, route handlers, and generic delivery orchestration use persistence
or driver interfaces. Driver support and database operations are owned by the
[runtime guide](./docs/technical/runtime.md).

### APP Data Transfer

The intentional migration of existing authoritative APP history from one APP
Database connection to another. No automatic transfer is Current; changing the
configured Connection Type does not make a newly created database equivalent to
the prior APP history.

### Trigger Processing

The stage that owns construction of the complete Action set for one persisted Trigger. Its contract and failure policy are owned by the [runtime guide](./docs/technical/runtime.md#trigger-processing).

### Action Delivery

The stage that owns one durable Action's delivery. Its destination, retry, and Result behavior is defined in the [runtime guide](./docs/technical/runtime.md#action-delivery).

_Avoid:_ shipping, dispatch, or processing when referring to this stage.

### Retry Attempt

One complete pass through either Trigger Processing or Action Delivery.

### Ambiguous Delivery

An Action Delivery outcome where the destination may have committed the operation even though Bridgekit did not receive a conclusive response. A safe retry requires a stable idempotency key.

### Idempotency Key

A stable identifier that allows an operation to be repeated without creating duplicate effects.

_Avoid:_ logging token, Core key.

### Mock Outbound Mode

A test and local-development mode in which destination interaction is
simulated. Its exact boundary is defined in the [runtime
guide](./docs/technical/runtime.md#offline-outbound-mode).

### Bree Worker

An isolated worker-execution boundary for asynchronous Bridgekit work. Scheduling and failure behavior are defined in the [runtime guide](./docs/technical/runtime.md#worker-lifecycle).

### Data Retention and Cleanup

Data Retention is the age-eligibility policy for authoritative TAR and Sync
history. Cleanup removes age-eligible records, except that Engine Sync Lifecycle
protected history remains ineligible while it represents current or active
work. The maintenance contract is defined in the
[runtime guide](./docs/technical/runtime.md#cleanup).

## Identity Concepts

### System Mapping / Mapping

A durable association between an APP Entity Record and one external system record. At most one active mapping exists in either direction for one entity type and system; inactive history is archived rather than discarded.

### System Record ID

The generated identifier assigned to a record by an external System. Its value
is a string or integer according to that System's System Entity Contract.
System Record IDs address records in that System and are stored in
`mappings.external_id`; they do not identify the canonical APP record.

### Business Identity Field

A canonical field declared to participate in matching records across systems.
The field's normalization, matching role, and authoritative sources are
explicit.

### APP Identity Store

The APP Database's identity-mapping role used by Adapters to resolve a
canonical entity across external systems.

### Primary Entity

The entity that an Adapter creates or updates in the Destination System.

### Referenced Entity

An entity that the Primary Entity depends on. Its identity must already be
mapped when the Adapter needs it.

### Canonical Entity Definition

The Bridgekit-owned declaration of one logical entity, its fields, and its relationships. It describes the shared domain shape; it does not represent a real entity instance.

_Avoid:_ Canonical Schema when referring to this domain model.

### Canonical Identity

The stable UUID of one APP Entity Record. External system identifiers remain in
System Mappings and never define canonical identity. Business Identity Values
are separate matching values, not canonical UUIDs.

### APP Entity Record

One real canonical identity held by the APP Database, with the current subset of persistent values needed for identity and cross-system matching.

### System Entity Contract

One system's declared representation of an entity, including its local names and the fields that participate in transfer or identity matching. Each participating local entity and field maps through the Canonical Entity Definition.

_Avoid:_ System Schema, external schema definition.

### Current Identity Projection

The current, minimal set of canonical values stored with an APP Entity Record for matching and routing. It is not an authoritative history of the entity's business state.

### Business Identity Value

One record's value for a Business Identity Field, such as an employee number or
account code. It participates in identity matching but is distinct from both
Canonical Identity and a System Record ID.

### Mapping Transform

A named, testable conversion between declared fields in a System Entity Contract and fields or relationships in a Canonical Entity Definition. Simple mappings may be direct; joins, splits, and value conversions use transforms.

### Entity Specialisation

A Canonical Entity Definition with its own identity lifecycle and relationship to a base entity. It inherits base fields logically without physically duplicating those values in its APP Entity Record.

### AppClient

The identity-ledger boundary used by Adapters and mapping persistence. Its
published interface and failure categories belong in the [technical
architecture](./docs/technical/architecture.md).

## Synchronization Concepts

### Polling Driver

A Client-owned system-specific reader that acquires raw external-system records
for a Sync Run. A Polling Driver returns checkpointed Polling Pages and may
provide retry hints, but it does not schedule durable retries, stage
checkpoints, or publish a complete snapshot. It is separate from an Action
Delivery Driver.

### Polling Page

A checkpointed Polling Driver result whose records may remain specific to the
Source System. A page can carry an optional next checkpoint and a Normalized
Polling Diagnostic. The Engine stages accepted pages and continues until the
Driver signals the complete snapshot.

### Poll Mapper

A Client-owned conversion that normalizes one raw record acquired by a
Polling Driver into the Engine Polling Record contract used for persistence and
reconciliation.

### Polling Record

The generic Engine-owned record produced by a Poll Mapper. It contains the
Source System identity evidence, canonical matching and transfer projections,
source representation, and observation metadata needed by a Poll Run.

### Normalized Polling Diagnostic

A transport-neutral retryable or terminal signal consumed by the Engine for one
Polling Page or Driver attempt. A diagnostic can include a retry hint and
normalized HTTP or vendor context. The Engine owns conversion of that hint
into the durable retry deadline.

### Sync Log

One external-system record observed within a Poll Run snapshot. Sync Logs are
eligible for reconciliation only after their Poll Run is complete.

### Sync Process Definition

A reusable declaration of one synchronization between a Source System,
Destination System, and Canonical Entity Definition. It owns field, authority,
matching, schedule, safety, and lifecycle policy rather than representing a
particular execution.

### Sync Schedule

The registered wall-clock recurrence and persisted future intent for a Sync
Process Definition. Its persisted intent remains authoritative after initial
registration. One schedule occurrence produces at most one Sync Run, and missed
occurrences may be coalesced into the latest due occurrence.

### Sync Run

One immutable occurrence of a Sync Process Definition, identified by its
schedule and scheduled instant. Once created, later schedule intent changes do
not alter, cancel, or replace it. A retry advances the same occurrence with new
processing evidence.

### Sync Lifecycle Transition

One complete Engine-owned semantic change in Sync lifecycle state. Its
admission rules, evidence and revision checks, durable effects, failure outcome,
and any terminal schedule consequence form one cohesive transition, rather
than separate caller-composed lifecycle operations.

### Sync Persistence Module

The single Engine-owned synchronization persistence seam. It accepts explicit
Sync lifecycle commands, returns durable occurrence state and revisions, and
provides the focused reads needed by workers and Client Projects. Polling,
reconciliation, Bootstrap, desire-generation, and Sync Process SQL sequencing
remain private adapter details rather than separate public persistence ports.
Entity-specific aggregate commands use registered contributions with validated
payloads and return semantic occurrence state plus durable invariants.

### Poll Run

One durable attempt to acquire a complete external-system snapshot for a Sync
Run. A Poll Run is complete only after every expected record and page has been
validated.

### Reconciliation Run

One comparison of complete snapshots or current identity evidence that
classifies records, proposes mappings, and creates the required Action plan for
a Sync Run.

### Bootstrap Policy

The Client Project-declared lifecycle rule governing whether a Sync Schedule
must complete Sync Bootstrap before normal scheduled occurrences may run. The
Engine generically validates, persists, and applies the declared policy; the
Client Project owns the concrete Sync Process and entity-specific Sync
Bootstrap activation contribution.

- `none`: Sync Bootstrap is not required by the schedule.
- `required-once`: at least one Sync Bootstrap Run must reach `SUCCESS` before
  normal scheduled occurrences may run. An active bootstrap continues to pause
  the schedule until it succeeds or its lifecycle restores the prior schedule
  state.

### Sync Bootstrap

The gated first-use reconciliation in which source and destination evidence is
compared before normal synchronization is enabled. Bootstrap produces a
reviewable proposal but does not enable recurring synchronization until an
operator explicitly activates the approved result.

### Sync Bootstrap Run

One durable occurrence of Sync Bootstrap. It associates the compared source
and destination evidence, the resulting review cases and decisions, and the final
activation outcome for one Sync Process.

### Bootstrap Start

The explicit operator authorization for one Sync Bootstrap Run to acquire its
source and Destination System evidence. Bootstrap Start admits compute and
external polling; it does not approve review cases or activate the resulting
baseline.

### Bootstrap Proposal Record

The semantic proposal and evidence for one System Record in a Sync Bootstrap
Run. It identifies the record, classifies the proposed outcome, and carries any
candidate record identities required to evaluate that proposal.

### Bootstrap Proposal Group

The connected set of Bootstrap Proposal Records that describe one relationship.
Mirrored Source and Destination records belong to the same group, so Bootstrap
Proposal Acceptance counts, accepts, or skips the relationship as one unit.

### Bootstrap Review Case

One proposed association or exclusion that requires an operator judgement
before a Sync Bootstrap Run can be activated. A case remains current only while
the evidence and proposal from which it was produced remain current. An OPEN
Destination-only `UNMANAGED` case is a proposed outcome, not an operator
classification.

### Bootstrap Review Decision

An accountable operator judgement for one Bootstrap Review Case. A decision
approves or rejects a proposed association, or classifies a Destination-only
record. It resolves review; it does not perform Bootstrap Activation.

### Bootstrap Proposal Acceptance

An operator decision to accept every current, definite Bootstrap proposal that
has no current operator decision. A definite proposal may map a Source record
to a Destination record, create a Destination record, or leave a Destination-only
record unmanaged; an ambiguous or already-decided proposal is excluded.

### Bootstrap Review Approval

An operator's explicit acceptance of one proposed Source-to-Destination
association. It approves exactly that association and cannot resolve an
unselected proposal by implication.

### Bootstrap Destination Classification

An operator's explicit classification of a Destination-only record. The Current
`UNMANAGED` classification places the record outside the synchronization
process's ownership.

### Unmanaged Destination Record

A destination-only record explicitly classified as outside the synchronization
process's ownership. It remains visible in the reviewed source of evidence but
does not acquire a source association through Bootstrap.

### Bootstrap Activation

The explicit, gated application of a fully reviewed Sync Bootstrap Run. It
establishes the approved baseline needed for normal synchronization and creates
any approved destination work through the supported application lifecycle.
Bootstrap Activation follows review resolution but is separate from Action
Delivery completion.

The operator lifecycle, review safeguards, and activation verification are
defined in the [Sync Bootstrap operator
runbook](./docs/technical/runtime.md#sync-bootstrap-operator-runbook).

### Action Delivery Completion

The milestone at which the Actions created by an operation have reached their
terminal delivery outcomes. For Sync Bootstrap, it is observed after Bootstrap
Activation and does not change the fact that review was previously resolved.

### Desired Projection

The current source-authoritative values a Destination System should represent
for one canonical identity.

### Delivered Projection

The last projection known to have been delivered successfully to a Destination
System.

### Deactivation

A destination-system operation that makes an external entity inactive while
preserving its record for audit or recovery.

### Mapping Archival

The transition that retains a superseded or absent System Mapping as
historical evidence but removes it from active identity resolution.

### Polling Worker

The polling responsibility within the Sync Worker. It acquires external-system
records and publishes a complete Poll Run with its Sync Logs.

### Reconciliation Worker

The reconciliation responsibility within the Sync Worker. It compares external
snapshots, classifies identity evidence, and proposes canonical mappings and
destination Actions.

### Sync Worker

A worker that advances one leased Sync Run through polling, reconciliation,
and an `ACTIONS_READY` handoff. It does not perform Action Delivery or final Sync
Run completion.

### Reconciliation State

The domain state of an identity candidate:

- `UNMAPPED`: no destination candidate was found.
- `PENDING_MANUAL_REVIEW`: one or more partial or ambiguous candidates require review.
- `MAPPED`: one high-confidence association is usable by Adapters.
- `ARCHIVED`: the identity or candidate is no longer active but remains auditable.

### Matching Rules

The domain policy describing which identity fields establish a full match, a
partial match, or no match. A full-match rule may declare alternative groups:
all fields in one group must match, while any matching group is sufficient.
Populated common Identity Fields that disagree conflict with a match, and empty
values supply neither positive evidence nor a conflict. Duplicate evidence
within a complete snapshot is ambiguous and requires manual review.

### Sync Policy

The per-system-pair policy describing which entities must be represented
across Source and Destination Systems.

These terms describe synchronization concepts independently of whether a
particular Client Project registers them for a given System or entity.
