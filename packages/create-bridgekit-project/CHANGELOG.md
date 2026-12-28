# Changelog

All notable changes to `@niceandjunky/create-bridgekit-project` will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com),
and this project adheres to [Semantic Versioning](https://semver.org).

## [Unreleased]

## [2.1.0] - 2026-12-28

### Added
- A vendor-specific Core Software v2 HR API Polling Driver in the generated
  Example template, with bearer authentication, response validation, keyset
  checkpoints, and retryable or terminal diagnostics.
- Polling Driver selection for API and SQLite HR connections across Bootstrap,
  scheduled Sync, and generated Example tests.

### Changed
- Coordinated generated Engine and Baseline dependencies with the 2.1.0
  package set.

## [2.0.0] - 2026-12-14

### Added
- Generated Client Projects configured for SQLite, PostgreSQL, MySQL, and
  MariaDB APP databases.

### Changed
- Coordinated initializer output with Engine and Baseline v2.0.0 packages.

## [1.0.1] - 2026-12-07

### Changed
- Coordinated the initializer package metadata with Engine and Baseline.

## [1.0.0] - 2026-12-06

### Added
- Initial public release of `@niceandjunky/create-bridgekit-project`.
- Interactive CLI scaffolding tool to generate standalone Bridgekit client projects.
- Pre-configured TypeScript project templates wired to `@niceandjunky/bridgekit-engine` and `@niceandjunky/bridgekit-baseline`.
- Licensed under the Apache License 2.0.
