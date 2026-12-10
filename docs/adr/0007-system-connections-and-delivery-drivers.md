# ADR-0007: System Connections and Action Delivery Drivers

> **Audience:** Maintainers adding destination delivery capabilities or changing external-system configuration.

**Status:** Accepted
**Date:** 2026-11-26
**Authors:** @niceandjunky, Copilot
**Related:** ADR-0002, ADR-0005, ADR-0006

---

## Context

Bridgekit must route one durable Action to a configured external System without
coupling Adapters or retry orchestration to transport details. A System can
expose API, SQLite, MySQL, MariaDB, or PostgreSQL Connection Types. The APP
Database uses the same canonical database Connection Types but is never an
external System Connection; both boundaries are governed by
[ADR-0014](./0014-multi-database-persistence-and-connections.md).

The accepted Sync lifecycle is distinct from Action Delivery. Polling and
reconciliation contributions supply snapshot and reconciliation semantics,
while ADR-0012 defines the Engine-owned coordination and TAR boundary.

## Decision

### System Connections

A System Connection is the validated runtime configuration for one named System. The selected Connection Type determines the only configuration branch used:

- `api` requires `<SYSTEM>_API_URL` and `<SYSTEM>_API_TOKEN`;
- `sqlite` requires `<SYSTEM>_CONNECTION_STRING`;
- `mysql`, `mariadb`, and `postgres` require a complete
  `<SYSTEM>_CONNECTION_STRING` plus structured TLS and pool policy.

`postgresql` is accepted as an input alias and normalizes to `postgres`.
Database connections use canonical, separate TLS and pool settings; connection
URL parameters cannot override those policies.

External System Connections are optional at startup. A selected but incomplete branch fails bootstrap before APP Database initialization. An omitted external connection remains unconfigured and later produces an explicit Action Delivery Result failure.

The APP System is not an interchangeable external connection.
`APP_CONNECTION_TYPE` selects an authoritative SQLite, PostgreSQL, MySQL, or
MariaDB APP Database implementation rather than a System Connection.

### Action Delivery Drivers

An Action Delivery Driver executes one operation for exactly one destination System and Connection Type. The Action Delivery registry selects the driver by `(targetSystem, connectionType)`.

An installed Client Project may contribute separate drivers for the same
System and different Connection Types, for example:

- `<system>/api`;
- `<system>/sqlite`.

Drivers return transport-neutral `success`, `retryable_failure`, or `terminal_failure` outcomes. They may include transport metadata for the Result, but they do not own durable Action claims, attempt counters, mapping persistence, or retry scheduling.

An Adapter prepares and transforms domain data into an Action. It never selects a driver or performs external SQL, HTTP, or retry work.

### Direct-SQL boundary

Direct-SQL ownership is permitted at these boundaries:

1. inside the APP persistence implementation for TAR, mapping, retry, cleanup, and APP-owned operational records;
2. inside the Baseline asynchronous Database Session adapters, only to execute
   caller-supplied SQL and manage driver connection, pooling, transaction,
   normalization, health, and shutdown concerns;
3. inside a Client Project's system-specific database driver for that external
   System's owned schema and SQL.

Baseline Database Adapters own no schema, migrations, business queries, or
direct System semantics. Client Project database drivers own those queries and
may compose Baseline sessions; generic orchestration, webhook handlers,
Adapters, and system-independent drivers do not construct or execute SQL.
Bridgekit never creates or migrates an external schema.

Database Dialect identifies normalized SQL behavior (`sqlite`, `mysql`,
`mariadb`, or `postgres`). Connection Type identifies the selected System
capability. A Database Adapter supplies the asynchronous session for that
connection; an Action Delivery Driver supplies one System-owned operation over
that session. These terms are distinct and not interchangeable.

### Sync polling is not Action Delivery

Polling Drivers and Poll Mappers are inbound Sync contributions. They do not
participate in Action Delivery worker selection. Registering them does not
change the Action Delivery registry or its retry policy; their lifecycle
coordination is governed by ADR-0012.

## Consequences

- Adding a destination driver requires an explicit registry key and verification for its System and Connection Type.
- Connection branches fail during configuration when their required values are
  absent or incompatible.
- Offline mock mode runs after a durable Action exists and records a simulated Result; it does not bypass Action construction or APP persistence.
- Current Result behavior is independent of transport: API delivery may include HTTP status metadata, while SQLite delivery records no HTTP status.
- The generic Sync lifecycle is Current under ADR-0012, while each concrete
  Polling Driver and Poll Mapper remains an explicit Client Project
  contribution with its own acceptance coverage.
- APP persistence and external System database drivers remain deliberately
  separate direct-SQL ownership boundaries; Baseline supplies reusable
  transport sessions between them.

## Verification

Focused tests verify configuration validation and driver classification.
Runtime E2E coverage proves Client Project routing through both `api` and
`sqlite`, persisted Result behavior, and startup rejection of incomplete
destination configuration.
