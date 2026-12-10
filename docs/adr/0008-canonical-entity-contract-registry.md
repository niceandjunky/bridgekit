# ADR-0008: Canonical Entity Contract Registry

> **Audience:** Maintainers implementing canonical entity materialisation, system-specific contracts, and data mapping.

**Status:** Accepted; initial implementation Current
**Date:** 2026-11-26
**Authors:** @niceandjunky, Copilot
**Related:** ADR-0002, ADR-0005, ADR-0007

## Context

Bridgekit needs one shared vocabulary for entity shapes without turning the APP Database into a replica of every external business system. The runtime therefore includes a registry that describes canonical entities, system-local representations, field transformations, matching rules, and relational composition alongside System Connections, external Action Delivery Drivers, and the mapping ledger.

Calling every concern a "schema" also hides important boundaries. Schema metadata, a real canonical identity, an external record association, transport credentials, and an external database table have different ownership and lifecycles.

## Decision

### Domain vocabulary

Bridgekit uses these distinct concepts:

- **Canonical Entity Definition**: Bridgekit-owned metadata for one logical entity, including fields and relationships.
- **APP Entity Record**: a real canonical identity held in the authoritative
  APP Database with a UUID ID and a minimal Current Identity Projection.
- **System Entity Contract**: one system's declared local shape and participation in inbound or outbound mapping.
- **System Mapping**: the durable association from an APP Entity Record to one record in one external System.
- **System Record ID**: an external System's generated record identifier, stored in `mappings.external_id`.
- **Business Identity Field**: a business value used for matching and transfer, such as Employee `employeeId`; it is not a System Mapping key.
- **System Connection**: the runtime `api` or `sqlite` access configuration for a System.

The Canonical Entity Definition is owned by Bridgekit as a whole. APP materialises it according to persistence metadata; APP is not treated as a peer external business system for modelling purposes.

### Materialisation boundary

APP is not an authoritative replica of complete external business records. It stores:

- one stable UUID for every canonical identity that Bridgekit must resolve;
- persistent Identity Fields required for matching and routing;
- persistent relationships needed to navigate canonical identities;
- lifecycle timestamps and soft-deletion state;
- System Mappings and their historical state.

A transient field may be validated and transformed during Trigger Processing, polling, reconciliation, or Action Delivery, but it must not produce an APP column or remain in an APP Entity Record.

Persistent values form a Current Identity Projection. They may be updated, but they are not the authoritative history of the external system's business state. TAR history and sync/audit records retain operational and snapshot history under their own policies.

### Canonical entities and specialisation

Every APP Entity Record type has an APP table and a Bridgekit-generated UUID. `id`, `createdAt`, `updatedAt`, and `deletedAt` are platform-owned lifecycle fields rather than repeated declarations in every entity definition.

Specialised entities may add fields and relationships but cannot redefine inherited field names, types, or mapping semantics. `Employee` is an entity with its own identity and APP table linked to `Person`; Person fields remain owned by the Person materialisation rather than being copied into Employee.

Logical names are independent of physical storage names. Canonical names are
code-facing and stable. `tableName` and `columnName` defaults or overrides
belong to APP materialisation, while API `routeName` and read/write paths belong
to the applicable System Entity Contract.

### System Entity Contracts

External systems declare only entities and fields in which they participate. Every declared external field must:

- map directly to a canonical field or relationship;
- participate in an explicit named Mapping Transform; or
- be intentionally marked ignored with a stated policy.

A mapping never connects two external systems directly. Every correspondence passes through a Canonical Entity Definition.

Field mappings may be one-to-one, many-to-one, one-to-many, or many-to-many when mediated by a named, testable transform. Mapping direction is explicit: `inbound`, `outbound`, or `bidirectional`. Non-lossless inverse transformations must be declared separately.

Fields and relationship paths must belong to the canonical entity selected by their parent System Entity Contract. Requiredness is evaluated at each System Entity Contract boundary; a field required by Learning is not necessarily required by HR.

### Identity and matching

For one entity type, one APP Entity Record has at most one active System Mapping in each System, and one external record has at most one active APP Entity Record. Historical or superseded associations use `ARCHIVED` state.

The System Record ID, Canonical Identity, and business Employee `employeeId` remain distinct through validation, materialisation, mapping resolution, and transfer. HR `id` and Learning `id` address their respective records and occupy separate HR/Learning System Mappings. Manager navigation first resolves the HR manager System Record ID to Canonical Identity and then resolves that identity through the Learning System Mapping.

Each Identity Field declares:

- whether APP persists it;
- its full, partial, or non-matching role;
- a deterministic normalisation policy;
- the Systems authoritative for supplying it.

A full-match declaration may contain multiple named groups. Every field in one
group must be present and equal after normalisation, while any complete group
may establish the match. Employee identity therefore accepts `employeeId`,
email, or the first-name/last-name pair as independent alternatives. A partial
match continues to require at least one configured partial field. Employee does
not declare a separate partial rule.

Populated common Identity Fields that disagree conflict even when another field
matches. Missing or empty values supply neither matching evidence nor conflict
evidence. Duplicate values for any full-match alternative inside either
complete snapshot, ambiguous candidates, or an external record already mapped to
a different canonical identity require manual review. Active mappings retain
precedence during duplicate and conflict review. Bridgekit must not guess, merge
automatically, or apply poll-order-dependent last-write-wins behavior.

An external deletion archives that System Mapping. It does not by itself soft-delete the APP Entity Record while the entity has other active required mappings or roles.

### Registry and validation

The registry is source-controlled TypeScript validated by Zod. Small factories define Systems, Canonical Entity Definitions, System Entity Contracts, and Mapping Transforms; TypeScript references avoid arbitrary string-based executable configuration.

Contracts carry versions. Until an explicit stable-use-case/release gate, `0.x` contracts may evolve with breaking changes after registry and integration tests pass. At that gate, incompatible removal, rename, type, requiredness, or cardinality changes require a major version and explicit migration/alias strategy.

Invalid definitions, missing transform targets, duplicate names, impossible physical-name collisions, parent/entity mismatches, and registry-to-migration drift fail startup. Malformed or untranslatable external records produce record-scoped Trigger, Action, or sync failures without terminating workers.

The registry validates expected APP tables and columns but never creates or
alters them dynamically. APP migrations remain reviewed, explicit artifacts and
must define equivalent SQLite and PostgreSQL behavior.

### Current implementation slice

> **Concrete Client Project example:** The following implementation details
> demonstrate the generic registry contract and are not reusable Engine policy.

The Current implementation provides:

- `Person` and `Employee` composition;
- persistent identifier fields;
- a manager relationship resolved through System Mappings;
- HR-to-Canonical-to-Learning transformations;
- a many-field Mapping Transform;
- normalised matching and ambiguous-candidate rejection;
- migration compatibility for the existing Current HR/Learning flow.

The current HR/Learning flow consumes this registry rather than maintaining a parallel implementation.

Automatic REST route generation, arbitrary SQL generation, and automatic
migration generation remain deferred. Scheduled Poll & Sync orchestration is
Current under ADR-0012; concrete registry contributions select the entities,
fields, matching rules, and lifecycle behavior for a Client Project.

## Rejected alternatives

### APP as a replica of all external business data

Rejected because it changes Bridgekit into the authoritative owner of duplicated business state and introduces reconciliation conflicts outside its current identity-ledger purpose.

### Direct mappings between external systems

Rejected because each additional System would create a growing matrix of pairwise mappings. Routing every contract through the canonical model keeps vocabulary and validation centralized.

### Treating the APP projection as an external peer contract

Rejected because APP is the authoritative materialisation of Bridgekit's canonical identities, not another vendor-owned domain. APP's physical tables are an implementation projection of the canonical model.

### Dynamic runtime DDL or generic JSON-only entity storage

Rejected because these hide constraints, complicate migration review, weaken relationship/index guarantees, and make registry-to-database drift harder to diagnose.

## Consequences

- Canonical entity metadata and APP identity records are separate but intentionally related concepts.
- The Current implementation adds reviewed per-entity APP tables; the generic `entities` table remains metadata infrastructure.
- New adapters must consume validated canonical/system contracts rather than silently inventing field mappings.
- External system schemas remain owned by those systems; Bridgekit validates what it accesses without creating or migrating external tables.
- Runtime work remains governed by TAR, System Connection, Trigger Processing, and Action Delivery ADRs.
- The canonical APP entity tables and registry are Current implementation.
  Scheduled Sync orchestration is also Current under ADR-0012. Automatic route
  or migration generation remains outside the Current boundary.

## Verification

The Current implementation includes verification for:

- registry validity, inheritance, naming, transform, and conflict tests;
- SQLite migration and schema-drift tests;
- one HR-to-Canonical-to-Learning integration test;
- manager relationship resolution coverage;
- normalisation and ambiguous-match coverage;
- `npm run type-check` and `npm run lint`.

Future entity definitions and contract extensions must preserve these checks and add equivalent coverage for any new fields, relationships, transforms, or materialisation rules.

## Related decisions

- [ADR-0002](./0002-sqlite-primary-logging-architecture.md): APP persistence authority and Current driver scope.
- [ADR-0005](./0005-pluggable-multi-system-architecture.md): distinct Planned
  multi-System identity and administration target.
- [ADR-0007](./0007-system-connections-and-delivery-drivers.md): System Connections, drivers, and Direct-SQL ownership.
- [ADR-0012](./0012-engine-owned-sync-lifecycle.md): Engine-owned Sync
  lifecycle and Client Project contributions.
- [Glossary](../../GLOSSARY.md): canonical domain terminology.
