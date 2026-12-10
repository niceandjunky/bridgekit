# ADR-0014: Multi-Database APP Persistence and System Connections

> **Audience:** Maintainers and operators selecting APP or external database
> connections and Client Projects owning database integrations.

**Status:** Accepted
**Date:** 2026-12-10
**Authors:** @niceandjunky, Copilot
**Related:** ADR-0002, ADR-0007, ADR-0009

## Context

The APP Database and external System database connections need the same
validated lifecycle controls without making their ownership or authority
equivalent. A Client Project also needs supported remote database options
without exposing vendor clients or external schema SQL through generic Engine
orchestration.

## Decision

### Canonical terms

Connection Type, Database Dialect, Database Adapter, and Action Delivery Driver
are defined in the [glossary](../../GLOSSARY.md). Their package and dependency
boundaries are defined by the [technical
architecture](../technical/architecture.md#database-terminology-and-boundary).

### Supported databases

SQLite, PostgreSQL 16, MySQL 8.0, and MariaDB 10.11 are Current APP Database
options. External Systems additionally support `api`. The `postgresql` input
value is an accepted alias and always normalizes to the canonical `postgres`
Connection Type and Dialect.

Database configuration details, structured TLS and pool policy, and
operational failure behavior are owned by the [runtime
guide](../technical/runtime.md#configuration).

### APP persistence

This ADR supersedes only the SQLite-only Current-driver portion of
[ADR-0002](./0002-sqlite-primary-logging-architecture.md). ADR-0002 remains
authoritative: exactly one configured APP Database is the authoritative TAR,
mapping, Sync, Bootstrap, retry, and operational store.

The Engine and its Client Project migrations use one asynchronous persistence
contract across every APP Dialect. Startup serializes migration under a
database-level lock. PostgreSQL uses advisory locks and transactional DDL;
MySQL and MariaDB use connection named locks because DDL auto-commits.

An invalid or unavailable APP connection, failed migration, or schema
incompatibility fails startup explicitly. Bridgekit never falls back to
another APP Database. Read-only operator inspection performs no migration,
uses a read-only transaction where supported, and rejects mutation.

Changing `APP_CONNECTION_TYPE` does not transfer prior history. A fresh remote
APP Database is a new, initially empty authoritative history after migrations.
Automatic SQLite-to-remote data transfer is deferred. Operators must use an
explicit reviewed transfer or recovery plan; the runtime must not present the
fresh target as an equivalent continuation of the old APP history.

### External System databases

External database connections are optional and System-specific. Selected but
incomplete configuration fails validation; an omitted external connection is a
valid unavailable state and produces an explicit delivery failure later.
An external connection failure is health-visible but is not fatal to an
otherwise valid Engine startup.

Baseline Database Adapters own no external schema, migration, business query,
or System semantics. Client Project database drivers own dialect-specific SQL,
identifier behavior, and generated-ID behavior for that System. The Engine
never creates or migrates an external System schema.

The Direct-SQL boundary is:

1. Engine-owned APP persistence;
2. Baseline adapter internals for the caller-supplied session contract;
3. Client Project-owned APP repositories and migrations;
4. Client Project-owned external System drivers.

Generic orchestration, Process Reactions, HTTP handlers, and Adapters do not
execute SQL.

## Consequences

- Runtime, Client migrations, repositories, Sync, Bootstrap, cleanup, and
  read-only inspection must preserve one semantic contract across all four APP
  Dialects.
- Real PostgreSQL, MySQL, and MariaDB services are required release gates;
  SQLite-only tests are not sufficient compatibility evidence.
- `postgresql` can be used in environment input but must not remain as an
  internal driver or Dialect identity.
- APP backups and restoration are database-native operations for the selected
  server, while external schemas remain owned by their System.
- Switching APP targets is a governance operation, not an implicit import.

## Verification

The database CI matrix proves migration, transaction, JSON, timestamp,
collation, claim, Sync, Bootstrap, cleanup, TLS, and read-only behavior against
PostgreSQL 16, MySQL 8.0, and MariaDB 10.11. Focused SQLite coverage and
architecture genericity checks remain required.
