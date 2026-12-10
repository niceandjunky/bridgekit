# ADR-0002: APP Database Is Authoritative

> **Audience:** Maintainers and operators responsible for APP persistence decisions.

**Status:** Accepted (driver scope superseded in part by ADR-0014)
**Date:** 2026-11-25
**Authors:** @niceandjunky, Copilot

## Decision

The selected APP Database is the sole authoritative store for Triggers, Actions, Results, mappings, and retry state. Bridgekit persists webhook Triggers locally before acknowledging ingestion and never depends on a separate Core ledger.

APP Database driver support is governed by
[ADR-0014](./0014-multi-database-persistence-and-connections.md). That record
supersedes only this decision's former SQLite-only Current-driver scope. This
ADR remains authoritative for the APP rule: the selected APP Database is the
sole source of truth for authoritative Bridgekit history.

Application and worker code depends on the driver-neutral `AppPersistence` or
asynchronous persistence boundary. Driver selection occurs before
initialization; unsupported selections fail explicitly without opening a
connection, running migrations, or falling back. Remote drivers use Baseline
Database Sessions and database-level migration serialization. PostgreSQL uses
advisory-locked transactional migrations; MySQL-family APP Databases use
connection named locks because DDL auto-commits. Atomic fenced claims and
driver-specific SQL remain behind the persistence boundary.

## Migration from the prior shipping design

Migration 12 rebuilds legacy TAR tables without shipping timestamps. Existing Trigger, Action, Result, mapping, and retry records remain readable in the APP Database. Migration does not contact an external Core service and does not backfill one.

## Consequences

- Webhook availability does not depend on a remote audit ledger.
- The local TAR lifecycle is complete without an asynchronous shipping acknowledgement.
- Retention is a single policy, `RETENTION_DAYS`, over authoritative APP records.
- Operators back up and maintain the configured APP Database directly.
- Remote APP Databases support the complete authoritative lifecycle, including
  read-only operator inspection, while preserving normalized common values.
- Bridgekit's HTTP surface remains limited to health and webhook ingestion.

## Related Documents

- [Technical architecture](../technical/architecture.md)
- [Runtime overview](../technical/runtime.md)
- [ADR-0014: Multi-Database APP Persistence and System Connections](./0014-multi-database-persistence-and-connections.md)
- [GLOSSARY](../../GLOSSARY.md)
