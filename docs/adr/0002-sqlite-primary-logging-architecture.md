# ADR-0002: APP Database Is Authoritative

**Status:** Accepted
**Date:** 2026-11-25
**Authors:** @niceandjunky, Copilot

## Decision

The selected APP Database is the sole authoritative store for Triggers, Actions, Results, mappings, and retry state. Bridgekit persists webhook Triggers locally before acknowledging ingestion and never depends on a separate Core ledger.

SQLite is the Current APP Database driver. Other drivers remain Planned until Bridgekit implements and validates their migration, configuration, connectivity, and operational contracts.

## Migration from the prior shipping design

Migration 12 rebuilds legacy TAR tables without shipping timestamps. Existing Trigger, Action, Result, mapping, and retry records remain readable in the APP Database. Migration does not contact an external Core service and does not backfill one.

## Consequences

- Webhook availability does not depend on a remote audit ledger.
- The local TAR lifecycle is complete without an asynchronous shipping acknowledgement.
- Retention is a single policy, `RETENTION_DAYS`, over authoritative APP records.
- Operators back up and maintain the configured APP Database directly.
- Bridgekit's HTTP surface remains limited to health and webhook ingestion.

## Related Documents

- [Technical architecture](../technical/architecture.md)
- [Runtime overview](../technical/runtime.md)
- [GLOSSARY](../../GLOSSARY.md)
