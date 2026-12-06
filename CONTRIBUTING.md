# Contributing to Bridgekit

Bridgekit welcomes contributions that improve its runtime, documentation, and operational safeguards. Start with a GitHub issue so the intended behavior, scope, and acceptance criteria can be discussed before implementation.

## Prerequisites and setup

- Use Node.js 22.18.0 or newer and npm.
- Install dependencies with `npm ci`.
- Copy `.env.example` when local runtime configuration is needed and keep secrets out of Git.

This repository is the contributor and package-development workspace. Public
Client Projects start with `npm create @niceandjunky/bridgekit-project@latest`;
they do not clone this monorepo. See the
[installation guide](./docs/technical/installation.md) for the complete
audience and ownership boundary, plus Debian/RHEL and generated-project
deployment guidance.

## Issue and branch workflow

Create or select an issue before beginning work. Keep the local default branch current, then create a focused branch named `feat/issue-<number>-<short-slug>` (for example, `feat/issue-105-apache-public-release`). Do not commit directly to `master` or `main`.

Make clean, atomic commits as each vertical slice becomes complete. Pull requests should explain the behavior and verification performed and include `Closes #<number>` for the issue being completed.

## Engineering requirements

- Write strict TypeScript as ES modules. Do not introduce CommonJS, `any`, or direct database-driver access in application code.
- Preserve the Trigger-Action-Result (TAR) lifecycle and log Trigger, Action, and Result operations in their required order.
- Keep Bree work isolated in workers. Workers must log failures and exit cleanly without crashing the parent process.
- Keep outbound behavior compatible with `MOCK_OUTBOUND=true`; after action logging, outbound clients must short-circuit network calls and record a simulated successful result.
- Use Zod for incoming payloads, transformations, and environment validation, and use Fastify 5 conventions for HTTP routes.
- Add focused tests at public interfaces and use explicit Vitest imports rather than relying on test globals.

See [GLOSSARY.md](./GLOSSARY.md) and the [documentation index](./docs/README.md) for canonical terminology and architecture references.

## Verification

Run commands from the repository root. Scope the test run to the files affected by the change:

```bash
MOCK_OUTBOUND=true npx vitest run scripts/license-headers.test.ts
npm run license:check
npm run type-check
npm run lint
```

For broader changes, run `MOCK_OUTBOUND=true npm run test:run` as well. Before submitting documentation changes, check links in tracked Markdown files with the repository's Markdown link checker.

## Package release

The root, `@niceandjunky/bridgekit-engine`,
`@niceandjunky/bridgekit-baseline`, and private HR/Learning workspace versions
must match exactly. Baseline pins the matching Engine version, the private
Client Project pins both scoped runtime packages, and the Blank Starter
initializer generates dependencies at the coordinated version. The root and
Client Project remain private; Engine, Baseline, and
`@niceandjunky/create-bridgekit-project` are the supported published packages.
Do not use a workspace or package-rename fallback to bypass a scope, ownership,
or authorization error.

Run the package-specific proof before proposing a release:

```bash
MOCK_OUTBOUND=true npx vitest run \
  src/__tests__/package-install.e2e.test.ts \
  src/__tests__/package-boundaries.test.ts
npm run architecture:check
npm run type-check
npm run lint
npm run license:check
npm run build
npm run package:smoke
```

The `Package Release` workflow can be dispatched manually only as a
non-publishing dry run. Publication is triggered only by publishing a reviewed
GitHub Release whose tag exactly matches `v<package version>`. It publishes
Engine, verifies registry availability, publishes Baseline, then publishes and
exercises the initializer before repeating the clean-install checks. After all
three packages are available, the workflow reruns the package smoke boundary
against their exact registry versions and validates both generated templates.
Pull-request package validation never publishes.

## SPDX header policy

Applicable first-party source files must begin with a valid leading comment containing:

```text
SPDX-License-Identifier: Apache-2.0
```

The dependency-free [license header script](./scripts/license-headers.mjs) checks the Git-tracked file inventory and covers:

- `src/**/*.ts`;
- `scripts/**/*.js`, `scripts/**/*.mjs`, `scripts/**/*.cjs`, `scripts/**/*.ts`, and `scripts/**/*.sh`;
- root configuration files ending in `.config.js`, `.config.mjs`, `.config.cjs`, or `.config.ts`.

The script intentionally excludes generated or vendor output, runtime and test data, package and lock metadata, documentation and legal text, data-only configuration formats, repository metadata, and paths named by its `EXCLUDED_DIRECTORY_PREFIXES` and `EXCLUDED_FILE_PATTERNS` constants. An extension inside `src/` or `scripts/` is not silently ignored: the check fails until it has an appropriate comment policy or an explicit, documented exclusion.

Run `npm run license:fix` after adding applicable files, then verify with `npm run license:check`. Repeated fixes are idempotent and preserve shebangs and required parser directives. If a new path genuinely cannot safely use a source header, add a named, narrow policy entry in the script and explain it here; never introduce a broad extension-based bypass that could hide future first-party files.

## Contribution hygiene and license

Do not include credentials, secrets, private data, generated artifacts, local databases, build output, or unrelated dependency changes. Review every staged file before committing.

Bridgekit is licensed under [Apache License 2.0](./LICENSE). Unless you explicitly state otherwise or a separate agreement applies, contributions intentionally submitted for inclusion are made under the project license. The root repository license remains authoritative.
