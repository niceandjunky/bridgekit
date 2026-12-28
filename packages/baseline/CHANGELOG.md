# Changelog

All notable changes to `@niceandjunky/bridgekit-baseline` will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com),
and this project adheres to [Semantic Versioning](https://semver.org).

## [Unreleased]

## [2.1.0] - 2026-12-28

### Changed
- API Polling Drivers can classify HTTP 408 Request Timeout responses as
  retryable alongside throttling and server failures.
- Coordinated Baseline's exact Engine dependency with the 2.1.0 package set.

## [2.0.0] - 2026-12-14

### Added
- Remote APP database transports for PostgreSQL 16, MySQL 8.0, and MariaDB
  10.11 alongside SQLite.

### Changed
- Coordinated Baseline's exact Engine dependency and release version with the
  other published v2 packages.

## [1.0.1] - 2026-12-07

### Changed
- Coordinated the Baseline release and its exact Engine dependency with the
  other Bridgekit packages.
- Updated installation documentation for the coordinated release.

## [1.0.0] - 2026-12-06

### Added
- Initial public release of `@niceandjunky/bridgekit-baseline`.
- Generic API transport primitives for Bridgekit integrations.
- Built-in SQLite transport primitives for local persistence and queuing.
- Integration with `@niceandjunky/bridgekit-engine` v1.0.0 contracts.
- Full TypeScript type definitions (`.d.ts`).
- Licensed under the Apache License 2.0.
