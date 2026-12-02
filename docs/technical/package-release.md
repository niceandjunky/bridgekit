# Bridgekit Package Release and Compatibility

> **Audience:** Maintainers publishing Bridgekit and integrators migrating from
> the original root package.

## Published packages

The `0.2.0` release coordinates three public packages:

| Package | Purpose | Supported root import |
| --- | --- | --- |
| `@niceandjunky/bridgekit-engine` | Runtime lifecycle, persistence, public configuration, contracts, and registries | `@niceandjunky/bridgekit-engine` |
| `@niceandjunky/bridgekit-baseline` | Generic API and SQLite transport primitives | `@niceandjunky/bridgekit-baseline` |
| `bridgekit` | Compatibility facade for legacy combined imports and the current HR/Learning runtime | `bridgekit` and legacy `bridgekit/engine` |

The `@niceandjunky/bridgekit-example` workspace is private. It supplies the
concrete HR/Learning Client Project but is not independently installable from
npm. The compatibility package bundles that private workspace.

All packages require Node.js 22.18.0 or newer. Public packages share one release
version, and internal exact-version dependencies preserve that relationship:

```text
Client Project -> Baseline 0.2.0 -> Engine 0.2.0
bridgekit 0.2.0 -> bundled private Client Project
                 -> Baseline 0.2.0
                 -> Engine 0.2.0
```

Engine does not depend on Baseline or the Client Project. Public consumers do
not import package implementation paths.

## Installation

Client Projects should install the scoped packages:

```bash
npm install @niceandjunky/bridgekit-engine@0.2.0 \
  @niceandjunky/bridgekit-baseline@0.2.0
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

Existing users of combined root imports may temporarily use:

```bash
npm install bridgekit@0.2.0
```

## Compatibility migration

The legacy `bridgekit` and `bridgekit/engine` exports are a migration facade,
not the preferred composition boundary. Move Engine values and types to
`@niceandjunky/bridgekit-engine` and transport primitives to
`@niceandjunky/bridgekit-baseline`.

The facade remains available throughout the complete `0.2.x` release line and
will not be removed in a patch release. A future removal must first be announced
as deprecated in release documentation and retained for at least one published
release with migration guidance. The first removal release may be after that
compatibility window; consumers must move to scoped package-root imports
before the announcement's removal target.

## Release gate

Publication is initiated only when a reviewed GitHub Release is published with
a tag exactly matching `v<package version>`. The workflow has no pull-request
trigger. A manual workflow dispatch executes the same validation as a
non-publishing dry run.

Before publication, the workflow:

1. validates that all coordinated manifests use the same version;
2. installs from the lockfile and runs package, architecture, type, lint,
   license, build, and smoke checks;
3. packs Engine, Baseline, and the compatibility facade and validates each
   archive;
4. stores the archives as workflow artifacts.

Only the published-release event proceeds to npm. The registry steps are:

1. publish `@niceandjunky/bridgekit-engine` with npm provenance and public
   access;
2. verify that exact Engine version is available;
3. publish `@niceandjunky/bridgekit-baseline` with provenance and public
   access;
4. verify that exact Baseline version is available and perform a clean install
   of both scoped packages;
5. publish the compatibility `bridgekit` package with provenance and public
   access under the explicit `compatibility` dist-tag. The package is installed
   by exact version and does not replace the registry's existing `latest` tag.

Each step uses an explicit package name and `set -euo pipefail`. Scope,
authorization, package-availability, version, or install failure stops the job.
The workflow never renames, redirects, or silently substitutes a package.

## Maintainer dry run

Dispatch **Package Release** from the GitHub Actions UI and inspect its uploaded
tarballs. The dispatch run performs `npm publish --dry-run` for each public package and
cannot enter the publication step.
