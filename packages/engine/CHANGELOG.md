# Changelog

All notable changes to `@niceandjunky/bridgekit-engine` will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com),
and this project adheres to [Semantic Versioning](https://semver.org).

## [Unreleased]

## [2.1.0] - 2026-12-28

### Added
- Public Polling Driver contracts for paged records, opaque checkpoints, and
  normalized retryable or terminal diagnostics.
- Resumable polling progress across scheduled Sync Runs and Bootstrap Runs.

### Changed
- Polling pages now preserve Source-System-specific records until the Client
  Project mapper produces Engine Polling Records.

## [2.0.0] - 2026-12-14

### Added
- Public asynchronous database contracts for SQLite, PostgreSQL, MySQL, and
  MariaDB APP persistence.

### Changed
- Coordinated the Engine release with Baseline and
  `@niceandjunky/create-bridgekit-project` for the v2 package set.

## [1.0.1] - 2026-12-07

### Changed
- Coordinated the Engine release version and installation documentation with the
  other Bridgekit packages.

## [1.0.0] - 2026-12-06

### Added
- Initial public release of `@niceandjunky/bridgekit-engine`.
- Public configuration schemas and validation contracts for the Bridgekit Engine.
- Core contribution contracts and extension interfaces.
- Full TypeScript type definitions (`.d.ts`).
- Licensed under the Apache License 2.0.
