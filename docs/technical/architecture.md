# Bridgekit Architecture

> **Audience:** Engineers and maintainers reviewing system topology and ownership boundaries.
>
> This document owns the component map. Detailed contracts link to the document that owns them.

## Runtime topology

```text
Source system
      |
      v
HTTP ingestion -> APP Database
                       |
                  Bree workers
                   /       \
                  v         v
       Trigger Processing     Cleanup
                  |
              durable Actions
                  |
                  v
           Action Delivery
                  |
       Action Delivery Driver
                  |
       System Connection (api/sqlite)
                  |
                  v
             Target system
```

## Component ownership

| Concern | Canonical owner |
| --- | --- |
| Routes, payloads, HMAC, deduplication, and HTTP responses | [Webhook contract](./webhooks.md) |
| Startup, configuration, APP Database operations, workers, retries, cleanup, and shutdown | [Runtime guide](./runtime.md) |
| Step-by-step implementation trace | [Webhook walkthrough](./webhooks-walkthrough.md) |
| Product scope and status | [Root README](../../README.md) |
| Domain vocabulary | [Glossary](../../GLOSSARY.md) |
| Architectural decisions | [ADR index](../adr/README.md) |

## Boundary principles

- The HTTP edge owns accepting and durably recording a Trigger; it does not own destination work.
- Trigger Processing owns construction of the complete durable Action set.
- Action Delivery owns one Action's external attempt and Result.
- The APP Database is the authoritative persistence boundary; application layers access it through persistence interfaces.
- Business capability remains separate from generic route acceptance.

## Integration vocabulary

| Term | Responsibility |
| --- | --- |
| System Connection | One validated, optional runtime configuration for a named System |
| Connection Type | The selected transport or persistence mode, currently `api` or `sqlite` |
| Adapter | Deterministically translates a Trigger into a destination Action after required identity preparation |
| Action Delivery Driver | Performs one Action operation for a destination System and Connection Type |
| Polling Driver | **Planned:** reads external-system snapshots for polling |
| Poll Mapper | **Planned:** converts a polled external record into the canonical polling model |

A System Connection does not perform domain transformation. An Adapter does not own HTTP or database delivery. The Action Delivery registry selects a driver by destination System and Connection Type.

## Direct-SQL policy

Direct SQL is allowed only at the authoritative APP persistence boundary (TAR, APP mappings, and APP-owned operations) and inside a system-specific SQLite driver. Adapters, route handlers, and generic delivery orchestration remain SQL-agnostic. External SQLite schemas are owned by their external System and are never created or migrated by Bridgekit.

## Decisions

- [ADR-0002](../adr/0002-sqlite-primary-logging-architecture.md): authoritative APP persistence.
- [ADR-0004](../adr/0004-webhook-handler-decomposition.md): webhook decomposition.
- [ADR-0006](../adr/0006-async-trigger-processing-and-adapter-preparation.md): asynchronous processing and retry ownership.
- [ADR-0007](../adr/0007-system-connections-and-delivery-drivers.md): System Connections, Action Delivery Drivers, and the Direct-SQL boundary.
- [ADR-0005](../adr/0005-pluggable-multi-system-architecture.md): Planned polling and reconciliation design.

Current implementation detail belongs in the linked technical documents, not in this topology map.
