# ADR-0007: System Connections and Action Delivery Drivers

> **Audience:** Maintainers adding destination delivery capabilities or changing external-system configuration.

**Status:** Accepted
**Date:** 2026-11-26
**Authors:** @niceandjunky, Copilot
**Related:** ADR-0002, ADR-0005, ADR-0006

---

## Context

Bridgekit must route one durable Action to a configured external System without coupling Adapters or retry orchestration to transport details. A System can expose one or more Connection Types, while the APP Database has a separate, narrower SQLite requirement.

The runtime also reserves tables and process concepts for future polling and reconciliation. Those Planned concepts must not be confused with Current Action Delivery.

## Decision

### System Connections

A System Connection is the validated runtime configuration for one named System. The selected Connection Type determines the only configuration branch used:

- `api` requires `<SYSTEM>_API_URL` and `<SYSTEM>_API_TOKEN`;
- `sqlite` requires `<SYSTEM>_CONNECTION_STRING` and the file must already exist.

External System Connections are optional at startup. A selected but incomplete branch fails bootstrap before APP Database initialization. An omitted external connection remains unconfigured and later produces an explicit Action Delivery Result failure.

The APP System is not an interchangeable external connection. `APP_CONNECTION_TYPE` must be `sqlite`, and APP paths use the authoritative persistence implementation.

### Action Delivery Drivers

An Action Delivery Driver executes one operation for exactly one destination System and Connection Type. The Action Delivery registry selects the driver by `(targetSystem, connectionType)`.

Current Learning Action Delivery supports:

- `learning/api`;
- `learning/sqlite`.

Drivers return transport-neutral `success`, `retryable_failure`, or `terminal_failure` outcomes. They may include transport metadata for the Result, but they do not own durable Action claims, attempt counters, mapping persistence, or retry scheduling.

An Adapter prepares and transforms domain data into an Action. It never selects a driver or performs external SQL, HTTP, or retry work.

### Direct-SQL boundary

Direct SQL is permitted only:

1. inside the APP persistence implementation for TAR, mapping, retry, cleanup, and APP-owned operational records;
2. inside a system-specific SQLite driver for that external System's owned schema.

Generic orchestration, webhook handlers, Adapters, and system-independent drivers do not execute SQL. A Learning SQLite driver may use Learning's canonical `employees` contract, but Bridgekit does not create or migrate that external schema.

### Polling remains Planned

Polling Drivers and Poll Mappers are Planned inbound capabilities. They do not participate in Current Action Delivery worker selection, and polling-related configuration does not imply that a polling worker is running.

## Consequences

- Adding a destination driver requires an explicit registry key and verification for its System and Connection Type.
- API and SQLite branches fail during configuration when their required values are absent.
- Offline mock mode runs after a durable Action exists and records a simulated Result; it does not bypass Action construction or APP persistence.
- Current Result behavior is independent of transport: API delivery may include HTTP status metadata, while SQLite delivery records no HTTP status.
- Polling and reconciliation remain Planned until dedicated drivers, workers, and acceptance coverage are implemented.
- APP persistence and external System SQLite persistence remain deliberately separate direct-SQL ownership boundaries.

## Verification

Focused tests verify configuration validation and driver classification. Runtime E2E coverage proves HR-to-Learning routing through both `api` and `sqlite`, persisted Result behavior, and startup rejection of incomplete target configuration.
