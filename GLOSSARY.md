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
exposes their lifecycle through Engine-owned contracts. Its hosting
implementation is private; Client Projects contribute integrations rather than
framework resources or scheduler jobs.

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

The selected capability boundary for a System Connection. Current external values are `api` and `sqlite`; the APP System supports only `sqlite`.

### Action Delivery Driver

A transport-specific implementation that executes one destination Action for a System and Connection Type. Current Learning drivers support API and system-specific SQLite delivery. Drivers return transport-neutral outcomes; they do not construct Actions or own retry orchestration.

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

**Current:** `hr`, implemented by the vendor Zellis.

**Planned:** `recruitment`, `crm`, and `booking`.

### Destination System / Target System

An external business system that receives an Action.

**Current:** `learning`, implemented by the vendor Cornerstone On Demand.

### Event Type

The category of a source event that helps select a registered Adapter.

**Current HR events:** `new-employee-joins` and `employee-updated`.

### Source ID

The source system's unique identifier for an event. Bridgekit uses the source system and Source ID together for deduplication; the same ID from a different source system is a different event.

### Vendor Mapping

Documentation that maps a generic Bridgekit domain name to the external vendor implementing it. Integrations use generic domains so a vendor replacement does not rename the domain concept.

## Resilience and Operations

### APP Database

The authoritative Bridgekit store for Triggers, Actions, Results, mappings, retry metadata, and operational history.

_Avoid:_ local fallback, buffer, Core replica, shipping store.

APP persistence access and system-specific SQLite driver access are the allowed direct-SQL boundaries. Higher-level Adapters, route handlers, and generic delivery orchestration use persistence or driver interfaces. Driver support and database operations are owned by the [runtime guide](./docs/technical/runtime.md).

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

A test and local-development mode in which target interaction is simulated. Its exact boundary is defined in the [runtime guide](./docs/technical/runtime.md#offline-outbound-mode).

### Bree Worker

An isolated worker-execution boundary for asynchronous Bridgekit work. Scheduling and failure behavior are defined in the [runtime guide](./docs/technical/runtime.md#worker-lifecycle).

### Data Retention and Cleanup

The age policy governing how long authoritative Trigger history remains available. The maintenance contract is defined in the [runtime guide](./docs/technical/runtime.md#cleanup).

## Identity Concepts

### System Mapping / Mapping

A durable association between an APP Entity Record and one external system record. At most one active mapping exists in either direction for one entity type and system; inactive history is archived rather than discarded.

### System Record ID

The generated identifier assigned to a record by an external System. Its value
is a string or integer according to that System's System Entity Contract.
System Record IDs address records in that System and are stored in
`mappings.external_id`; they do not identify the canonical APP record.

### Employee `employeeId`

The business identifier supplied by HR for identity matching and transfer. It is distinct from both the canonical UUID and generated System Record IDs. APP normalizes it with trim/lowercase semantics and persists the Current Identity Projection value; it is never a System Mapping key.

### APP Identity Store

The APP Database's identity-mapping role used by Adapters to resolve a canonical entity across external systems. Broader polling and reconciliation capabilities are **Planned**.

### Primary Entity

The entity that a current Adapter creates or updates in the destination system.

### Referenced Entity

An entity that the primary entity depends on, such as a manager. A referenced identity must already be mapped when the Adapter needs it.

### Canonical Entity Definition

The Bridgekit-owned declaration of one logical entity, its fields, and its relationships. It describes the shared domain shape; it does not represent a real entity instance.

_Avoid:_ Canonical Schema when referring to this domain model.

### Canonical Identity

The stable UUID of one APP Entity Record. External system identifiers remain in System Mappings and never define canonical identity. Business Identity Fields such as Employee `employeeId` are separate matching values, not canonical UUIDs.

### APP Entity Record

One real canonical identity held by the APP Database, with the current subset of persistent values needed for identity and cross-system matching.

### System Entity Contract

One system's declared representation of an entity, including its local names and the fields that participate in transfer or identity matching. Each participating local entity and field maps through the Canonical Entity Definition.

_Avoid:_ System Schema, external schema definition.

### Current Identity Projection

The current, minimal set of canonical values stored with an APP Entity Record for matching and routing. It is not an authoritative history of the entity's business state.

### Identity Field

A canonical field whose normalised value participates in matching APP Entity Records across systems. Its matching role and every system allowed to authoritatively supply it are explicit.

### Mapping Transform

A named, testable conversion between declared fields in a System Entity Contract and fields or relationships in a Canonical Entity Definition. Simple mappings may be direct; joins, splits, and value conversions use transforms.

### Entity Specialisation

A Canonical Entity Definition with its own identity lifecycle and relationship to a base entity. It inherits base fields logically without physically duplicating those values in its APP Entity Record.

### AppClient

The identity-ledger boundary used by Adapters and mapping persistence. Its Current interface and failure categories belong in the [technical architecture](./docs/technical/architecture.md).

## Planned Reconciliation Concepts

### Polling Driver

**Status: Planned generically; Current for HR Employee sync.** A system-specific reader that fetches an external-system snapshot for polling. A Polling Driver is separate from an Action Delivery Driver. Bridgekit currently uses the HR SQLite snapshot source for the concrete `hr-employees-learning` process.

### Poll Mapper

**Status: Planned.** A mapper that converts one polled external record into the canonical polling representation used by reconciliation.

### Sync Log

**Status: Current for the HR Employee sync; Planned generically.** One external-system record observed within a Poll Run snapshot. Sync Logs are eligible for reconciliation only after their Poll Run is explicitly complete.

### Sync Process Definition

**Status: Planned.** The reusable declaration of one synchronization between a source System, target System, and Canonical Entity Definition. It owns field, authority, matching, schedule, safety, and lifecycle policy rather than representing a particular execution.

### Sync Schedule

The registered wall-clock recurrence and persisted scheduling state for a Sync
Process Definition. Current runtime support durably registers and leases schedule
occurrences. Polling and reconciliation of the resulting Sync Run remain Planned.
One schedule occurrence produces at most one Sync Run.

### Sync Run

One immutable occurrence of a Sync Process Definition, identified by its
schedule and scheduled instant. Current scheduling support persists the initial
`PENDING_POLL` run and its scheduled Trigger. The end-to-end polling,
reconciliation, and Action aggregate phases remain Planned.

### Poll Run

**Status: Current for HR Employee sync; Planned generically.** One durable attempt to acquire a complete external-system snapshot for a Sync Run. A Poll Run is complete only after every expected record and page has been validated.

### Reconciliation Run

**Status: Current for HR Employee sync; Planned generically.** One comparison of complete snapshots or current identity evidence that classifies records, proposes mappings, and creates the desired Action plan for a Sync Run.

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

**Status: Current for HR Employee sync; Planned generically.** The gated
first-use reconciliation in which source and target evidence is compared before
normal synchronization is enabled. Bootstrap produces a reviewable proposal
but does not enable the recurring sync until an operator explicitly activates
the approved result.

### Sync Bootstrap Run

One durable occurrence of Sync Bootstrap. It associates the compared source
and target evidence, the resulting review cases and decisions, and the final
activation outcome for one Sync Process.

### Bootstrap Review Case

One proposed association or exclusion that requires an operator judgement
before a Sync Bootstrap Run can be activated. A case remains current only while
the evidence and proposal from which it was produced remain current.

### Bootstrap Review Decision

An accountable operator judgement for one Bootstrap Review Case. A decision
identifies the reviewed candidate association or target-only classification,
the reviewer, the rationale, and the evidence on which the judgement was
based.

### Unmanaged Target Record

A target-only record explicitly classified as outside the synchronization
process's ownership. It remains visible in the reviewed source of evidence but
does not acquire a source association through Bootstrap.

### Bootstrap Activation

The explicit, gated application of a fully reviewed Sync Bootstrap Run. It
establishes the approved baseline needed for normal synchronization and creates
any approved destination work through the supported application lifecycle.

The operator lifecycle, review safeguards, and activation verification are
defined in the [Sync Bootstrap operator lifecycle](./docs/technical/runtime.md#sync-bootstrap-operator-review).

### Desired Projection

**Status: Planned.** The current source-authoritative values a target System should represent for one canonical identity.

### Delivered Projection

**Status: Planned.** The last projection known to have been delivered successfully to a target System.

### Deactivation

**Status: Current for Learning Employees.** A destination-system operation
that makes an external entity inactive while preserving the target's record
for audit or recovery. For authoritative HR absence, source and target
mappings remain active until deactivation succeeds or is already satisfied.

### Mapping Archival

**Status: Planned.** The transition that retains a superseded or absent System Mapping as historical evidence but removes it from active identity resolution.

### Polling Worker

**Status: Planned.** The polling responsibility within the Sync Worker. It fetches external-system records and publishes a complete Poll Run with its Sync Logs.

### Reconciliation Worker

**Status: Planned.** The reconciliation responsibility within the Sync Worker. It compares external snapshots, classifies identity evidence, and proposes canonical mappings and destination Actions.

### Sync Worker

**Status: Planned.** A worker that advances one leased Sync Run through polling, reconciliation, and durable Action-set creation. It does not perform Action Delivery.

### Reconciliation State

The domain state of an identity candidate:

- `UNMAPPED`: no target candidate was found.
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

The per-system-pair policy describing which entities must be represented across source and target systems.

Entries marked **Planned** describe future capability; current code and
operator documentation must not present those entries as implemented. Entries
with qualified Current status identify the concrete supported behavior without
generalising it to every System or entity.
