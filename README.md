# Bridgekit

> **Audience:** Product stakeholders, operators, integrators, and contributors choosing whether and how to install Bridgekit.

Bridgekit is a CLI-operated integration runtime. It receives CloudEvents webhooks, records the Trigger-Action-Result (TAR) lifecycle in an authoritative APP Database, and delivers registered destination Actions asynchronously.

[![npm version](https://img.shields.io/npm/v/@niceandjunky/bridgekit-engine.svg)]([https://npmjs.com](https://www.npmjs.com/package/@niceandjunky/bridgekit-engine))

## Product status

- **Current:** HR `new-employee-joins` and `employee-updated` integrations to Learning.
- **Current:** Scheduled `hr-employees-learning` bootstrap, complete HR snapshot polling, reconciliation, and create/update/deactivate delivery after operator activation.
- **Current:** SQLite APP Database, HMAC-verified webhook ingestion, independent Trigger Processing and Action Delivery, and outbound mock mode.
- **Planned:** Generic polling extensions, routine target polling, additional APP Database drivers, and integrations beyond HR to Learning.
- **Current boundary:** Bridgekit is CLI-only. It does not provide a management UI or an additional HTTP management API. A separate project may provide the everyday front end. Operators interact through configuration and deliberate APP Database maintenance.
- **Current boundary:** the Bridgekit Engine owns Fastify and Bree as private
  runtime dependencies, and the public composition/export boundaries are
  host-neutral. The runtime and contracts are physically published as separate
  packages; see the [technical architecture](./docs/technical/architecture.md).

## Status language

**Current** means implemented and verified. **Planned** means intended but not implemented. Both labels must stay next to the claim they qualify.

## Documentation

- [Business outcomes and safeguards](./docs/business/overview.md)
- [Technical architecture and package ownership](./docs/technical/architecture.md)
- [Installation and Linux deployment](./docs/technical/installation.md)
- [Runtime operations](./docs/technical/runtime.md)
- [Documentation ownership index](./docs/README.md)
- [Package release](./docs/technical/package-release.md)
- [Architecture decisions](./docs/adr/README.md)
- [Contributor guide](./CONTRIBUTING.md)
- [Agent workflow guidance](./docs/agents/README.md)
- [Domain terminology](./GLOSSARY.md)

## Packages and ownership

Bridgekit requires Node.js 22.18.0 or newer. The coordinated `1.0.0` release contains three public packages:

| Package | Public API | Owner |
| --- | --- | --- |
| `@niceandjunky/bridgekit-engine` | Runtime lifecycle, configuration, persistence, contribution contracts, and registries from the package root | Reusable Engine |
| `@niceandjunky/bridgekit-baseline` | Generic API and SQLite transport primitives from the package root | Reusable Baseline |
| `@niceandjunky/create-bridgekit-project` | Non-interactive generator for a standalone Blank Starter | Project initializer |

The `@niceandjunky/bridgekit-example` workspace is the private HR/Learning
Client Project. It is not published.

The dependency direction is:

```text
Client Project -> Baseline -> Engine
Client Project -> Engine
```

Engine never depends on Baseline or the Client Project. New Client Projects
must import only package roots; deep imports are unsupported.

## Install

Start a standalone Client Project with the public initializer:

```bash
npm create @niceandjunky/bridgekit-project@latest
```

It interactively prompts for the target directory, npm package name, display
name, and one of these templates:

- **Blank Starter**: the minimal Client Project for an integration you own.
- **HR/Learning Example**: the complete standalone HR-to-Learning example,
  still under the generated project's ownership.

For automation, specify every project value and the template explicitly:

```bash
npm create @niceandjunky/bridgekit-project@latest -- \
  ./my-bridgekit-project \
  --name @acme/my-bridgekit-project \
  --display-name "My Bridgekit Project" \
  --template blank
```

Replace `blank` with `example` for the HR/Learning Example. The initializer
pins the Engine and Baseline versions to its coordinated release and generates
a lockfile by default. Use an exact initializer version such as `@1.0.0`
instead of `@latest` when reproducibility matters.

Generated-project ownership and upgrade policy are documented in the
[installation guide](./docs/technical/installation.md)
for deterministic flags, Debian/RHEL prerequisites, and copy-ready systemd,
firewall, upgrade, and backup operations.

Package consumers that already own a Node.js project can install the reusable
Engine and Baseline directly:

```bash
npm install @niceandjunky/bridgekit-engine@1.0.0 \
  @niceandjunky/bridgekit-baseline@1.0.0
```

The repository root and `@niceandjunky/bridgekit-example` are private. They
are contributor surfaces for local development and package verification, not
the public installation path. Do not install the private Example package.

Contributors and Engine or Baseline maintainers clone the monorepo:

```bash
git clone https://github.com/niceandjunky/bridgekit.git
cd bridgekit
npm ci
```

Copy `.env.example` and configure it using the canonical [runtime configuration and operations guide](./docs/technical/runtime.md). Build, run, integration, database-maintenance, and migration instructions live with the technical documentation rather than in this product overview.

## License

Bridgekit is licensed under the [Apache License 2.0](./LICENSE). Contributions are made under the project license; the repository license remains authoritative.
