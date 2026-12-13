# Bridgekit Package Release

> **Audience:** Maintainers publishing Bridgekit packages and integrators
> installing the supported public APIs.

Public Client Projects normally begin with the verified initializer documented
in the [installation guide](./installation.md). This document owns publication
and package-consumer boundaries, including how direct package consumers select
the coordinated runtime version.

## Published packages

The coordinated release publishes three packages:

| Package | Purpose | Supported import |
| --- | --- | --- |
| `@niceandjunky/bridgekit-engine` | Runtime lifecycle, persistence, public configuration, contracts, and registries | `@niceandjunky/bridgekit-engine` |
| `@niceandjunky/bridgekit-baseline` | Generic API and asynchronous database transport primitives | `@niceandjunky/bridgekit-baseline` |
| `@niceandjunky/create-bridgekit-project` | Blank Starter and HR/Learning Example initializer | `npm create @niceandjunky/bridgekit-project` |

The `@niceandjunky/bridgekit-example` workspace is private. It supplies the
concrete HR/Learning Client Project but is not independently installable. The
repository root is also private and provides the local example server; it is
not an npm compatibility facade.

All packages require Node.js 22.18.0 or newer. Published packages and the
private workspaces use one coordinated development version. Initializer
templates pin Engine and Baseline exactly to the initializer version. Internal
dependencies are pinned to preserve that relationship:

```text
Client Project -> Baseline -> Engine
```

Engine does not depend on Baseline or the Client Project. Consumers import only
the supported package roots; implementation paths are not public.

## Major-release migration notes: asynchronous persistence and databases

The multi-database release is a source-breaking migration for Client Projects.
Replace synchronous Entity migration and repository callbacks that use
`prepare`, `get`, `all`, `run`, or `transaction(() => ...)` with the public
asynchronous Database Session contract. Migrations, repositories, and
materializers must return and await promises; transaction callbacks are
asynchronous and receive an asynchronous transaction object.

Upgrade intentionally: existing SQLite APP data remains supported, but the
synchronous Engine callback types and factories are no longer part of the
published package surface. The generated Blank and Example projects are the
reference migration shape and import only the supported Engine and Baseline
package roots.

The legacy synchronous `initializeAppPersistence` compatibility opener is
removed. Full APP Persistence consumers should use
`openAsyncAppPersistence`; Client Projects that need the Sync Persistence
module should use `openSyncPersistence`. Lower-level Engine tests should call
the SQLite adapter or Composition seam that owns the behavior under test
instead of restoring an internal compatibility alias.

Asynchronous `processSyncClaim` and `processSyncBootstrap` callbacks should
declare `AsyncSyncPersistenceConnection` from
`@niceandjunky/bridgekit-engine`. That capability exposes only `sync`; it
deliberately excludes APP-wide close, transaction, TAR, and SQL methods. The
Worker temporarily adapts registrations typed with the former full
`AsyncAppPersistence` shape through the focused callback boundary, so existing
callbacks that consume supported `sync` operations continue to work. New
templates use the narrow type. The broad callback compatibility form is
temporary and will be removed in the later persistence-contract contraction.

Repositories should execute portable, parameterized SQL through the supplied
session rather than retain a vendor client or a synchronous SQLite callback.
Dialect-specific SQL remains a Client Project responsibility, with the
canonical Dialect available from `session.dialect`. Test migration and
repository behavior on every selected APP server.

APP databases may now be SQLite, PostgreSQL 16, MySQL 8.0, or MariaDB 10.11.
`postgresql` normalizes to `postgres`. Selecting a fresh APP target does not
transfer the existing SQLite history; automatic SQLite-to-remote APP migration
is deferred. Major-release adopters need a reviewed backup and transfer or
restore plan before changing APP targets.

## Installation

The [installation guide](./installation.md) owns initializer prompts,
templates, deterministic flags, lockfile behavior, generated-project upgrade
ownership, and Linux operations. It also distinguishes generated Client
Projects from direct package consumers and monorepo contributors.

Both generated variants install only the supported public package roots at the
initializer's coordinated version. The Example remains Mock Outbound by
default.

Client Projects install the scoped packages:

```bash
npm install @niceandjunky/bridgekit-engine@1.0.1 \
  @niceandjunky/bridgekit-baseline@1.0.1
```

Import each supported package root:

```ts
import {
  createEngine,
  defineEngineConfiguration,
} from '@niceandjunky/bridgekit-engine';
import {
  ApiDriver,
  SqliteDriver,
} from '@niceandjunky/bridgekit-baseline';
```

The unscoped `bridgekit` package and `bridgekit/engine` entry point are not part
of the release surface. New integrations must compose the scoped package roots
directly.

## Release gate

Publication is initiated only when a reviewed GitHub Release is published with
a tag exactly matching `v<package version>`. The workflow has no pull-request
trigger. A manual workflow dispatch executes the same validation as a
non-publishing dry run.

Before publication, the workflow:

1. validates that the Engine, Baseline, root, and private example manifests use
   the same coordinated version;
2. installs from the lockfile and runs package, initializer, architecture, type, lint,
   license, build, and smoke checks;
3. requires the real PostgreSQL 16, MySQL 8.0, and MariaDB 10.11 database matrix
   to pass, including migrations, transactions, Sync, Bootstrap, cleanup,
   read-only inspection, and TLS coverage;
4. packs Engine, Baseline, and the initializer and validates each archive;
5. stores the three archives as workflow artifacts.

Only the published-release event proceeds to npm. The registry steps are:

1. publish `@niceandjunky/bridgekit-engine` with npm provenance and public
   access;
2. verify that exact Engine version is available;
3. publish `@niceandjunky/bridgekit-baseline` with provenance and public
   access;
4. publish `@niceandjunky/create-bridgekit-project` with provenance and public
   access after both runtime packages are available;
5. verify exact versions and exercise a clean public-package install.

Each step uses an explicit package name and `set -euo pipefail`. Scope,
authorization, package-availability, version, or install failure stops the job.
The workflow never renames, redirects, or silently substitutes a package.

## Maintainer dry run

Dispatch **Package Release** from the GitHub Actions UI and inspect its three
uploaded tarballs. The dispatch run performs `npm publish --dry-run` for both
runtime packages and the initializer, and cannot enter the publication step.
