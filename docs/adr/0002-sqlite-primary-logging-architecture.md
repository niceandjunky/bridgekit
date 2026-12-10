# ADR-0002: APP Database Is Authoritative

> **Audience:** Maintainers and operators responsible for APP persistence decisions.

**Status:** Accepted
**Date:** 2026-11-25
**Authors:** @niceandjunky, Copilot

## Decision

The selected APP Database is the sole authoritative store for Triggers, Actions, Results, mappings, and retry state. Bridgekit persists webhook Triggers locally before acknowledging ingestion and never depends on a separate Core ledger.

SQLite and PostgreSQL 16 are Current APP Database drivers. MySQL and MariaDB
remain Planned until Bridgekit implements and validates their migration,
configuration, connectivity, and operational contracts.

Application and worker code depends on the driver-neutral `AppPersistence` or
asynchronous persistence boundary. Driver selection occurs before
initialization; unsupported selections fail explicitly without opening a
connection, running migrations, or falling back. PostgreSQL uses Baseline
Database Sessions, advisory-locked transactional migrations, and atomic fenced
claims. Driver-specific SQL remains behind that boundary.

## Migration from the prior shipping design

Migration 12 rebuilds legacy TAR tables without shipping timestamps. Existing Trigger, Action, Result, mapping, and retry records remain readable in the APP Database. Migration does not contact an external Core service and does not backfill one.

## Consequences

- Webhook availability does not depend on a remote audit ledger.
- The local TAR lifecycle is complete without an asynchronous shipping acknowledgement.
- Retention is a single policy, `RETENTION_DAYS`, over authoritative APP records.
- Operators back up and maintain the configured APP Database directly.
- PostgreSQL supports the complete authoritative lifecycle, including
  read-only operator inspection, while preserving normalized common values.
- Bridgekit's HTTP surface remains limited to health and webhook ingestion.

## Related Documents

- [Technical architecture](../technical/architecture.md)
- [Runtime overview](../technical/runtime.md)
- [GLOSSARY](../../GLOSSARY.md)
