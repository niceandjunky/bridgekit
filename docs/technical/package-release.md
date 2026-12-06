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
| `@niceandjunky/bridgekit-baseline` | Generic API and SQLite transport primitives | `@niceandjunky/bridgekit-baseline` |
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

## Installation

Create a Blank Starter interactively:

```bash
npm create @niceandjunky/bridgekit-project@latest
```

Choose **Blank Starter** or **HR/Learning Example**. For deterministic
automation, pass the directory, names, and template. Use an exact initializer
version instead of `@latest` to pin the release:

```bash
npm create @niceandjunky/bridgekit-project@0.2.0 -- \
  ./my-bridgekit-project \
  --name @acme/my-bridgekit-project \
  --display-name "My Bridgekit Project" \
  --template blank
```

Both generated variants install only the supported public package roots at the
initializer's coordinated version. The Example additionally retains the
canonical webhook, TAR, Driver, APP persistence, Sync, schedule, Bootstrap,
and operator CLI behavior with Mock Outbound enabled by default.

Generated projects own their later upgrades; the initializer does not migrate
an existing project. See the [installation guide](./installation.md) for all
prompts, deterministic flags, lockfile behavior, and generated-project Linux
operations.

Client Projects install the scoped packages:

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
3. packs Engine, Baseline, and the initializer and validates each archive;
4. stores the three archives as workflow artifacts.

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
