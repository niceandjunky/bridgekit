# Architecture Decision Records

> **Audience:** Maintainers and contributors resolving architectural questions.
>
> Active ADRs are forward-looking implementation constraints. Superseded ADRs are historical evidence and are never Current guidance.

## Active implementation guidance

- [ADR-0001](./0001-trigger-action-result-event-model.md): TAR event and Adapter model.
- [ADR-0002](./0002-sqlite-primary-logging-architecture.md): authoritative APP persistence; its driver-scope decision is superseded in part by ADR-0014.
- [ADR-0003](./0003-dependency-versioning-and-automation.md): dependency versioning policy.
- [ADR-0004](./0004-webhook-handler-decomposition.md): webhook handler decomposition.
- [ADR-0006](./0006-async-trigger-processing-and-adapter-preparation.md): asynchronous Trigger Processing and independent Action Delivery retries.
- [ADR-0007](./0007-system-connections-and-delivery-drivers.md): System Connections, Action Delivery Drivers, and the Direct-SQL boundary.
- [ADR-0008](./0008-canonical-entity-contract-registry.md): canonical entity definitions, APP identity projections, system contracts, and mapping boundaries.
- [ADR-0009](./0009-engine-systems-and-drivers-ownership.md): accepted Engine, Engine Baseline, Client Business, and Vendor Driver ownership, including coordinated package publication.
- [ADR-0011](./0011-reusable-package-genericity.md): enforceable genericity of reusable Engine and Baseline package trees.
- [ADR-0012](./0012-engine-owned-sync-lifecycle.md): Engine-owned Sync lifecycle commands, revision protection, transactional completion, and Client Project contributions.
- [ADR-0013](./0013-operator-started-sync-bootstrap.md): explicit operator admission of Sync Bootstrap polling.
- [ADR-0014](./0014-multi-database-persistence-and-connections.md): multi-database APP persistence, normalized Connection Types, Database Adapters, and external database ownership.
- [ADR-0015](./0015-bulk-sync-bootstrap-proposal-acceptance.md): atomic bulk acceptance of definite, untouched Sync Bootstrap proposals.

## Planned design

- [ADR-0005](./0005-pluggable-multi-system-architecture.md): target
  multi-system identity and administration design. Its distinct Planned
  sections are not superseded by the accepted Sync lifecycle in ADR-0012.

## Archive

Superseded Core-era and obsolete phase decisions live under [archive](./archive/). They are preserved for historical context and are not active guidance:

- [Archived ADR-0002](./archive/0002-zellis-phase-1-ingestion.md): superseded Core fallback and Phase 1 design.
- [Archived ADR-0010](./archive/0010-poll-and-sync-process.md): superseded
  Poll & Sync architecture and concrete HR Employee process, preserved as
  historical context after ADR-0012.

When a decision is superseded, mark its status and link to the replacement. Keep the old material in one archive location and update active technical documents rather than silently rewriting historical behavior.

Verified Current behavior belongs in the [technical runtime](../technical/runtime.md) and [webhook contract](../technical/webhooks.md); glossary definitions belong in [`GLOSSARY.md`](../../GLOSSARY.md).
Current package ownership and the generic process map belong in the
[technical architecture](../technical/architecture.md). Historical extraction
scope and accepted ownership constraints remain in
[ADR-0009](./0009-engine-systems-and-drivers-ownership.md).
