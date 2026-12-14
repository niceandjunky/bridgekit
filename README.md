# Bridgekit

> **Audience:** Product stakeholders, operators, integrators, and contributors choosing whether and how to install Bridgekit.

Bridgekit helps software developers build reliable client integrations without rebuilding the plumbing. Define your systems, data contracts, mappings, and delivery drivers in a TypeScript project you own.

Bridgekit ingests CloudEvents webhooks or runs scheduled synchronizations, durably records every Trigger -> Action -> Result, retries eligible failures, and exposes each destination's outcome independently for investigation.

Start from a minimal project or a working HR-to-Learning example, keep domain-specific logic under your control, and use the CLI to operate it without an additional hosted platform or management service. Bridgekit's verified integrations currently cover HR-to-Learning, while its Engine and transport Baseline provide the composition model for your next client integration.

[![npm version](https://img.shields.io/npm/v/@niceandjunky/bridgekit-engine.svg)](https://www.npmjs.com/package/@niceandjunky/bridgekit-engine)

## Build the client integration, not the infrastructure

The work that usually slows an integration down is already available as a
durable runtime: authenticated event intake, deduplication, asynchronous
processing, independent destination delivery, retries, audit history, and a
clear operator path for failures that need human attention. The reusable
Engine handles that lifecycle while your Client Project keeps ownership of the
systems, mappings, policies, and vendor-specific behavior that make the
integration fit the client.

**Available now:** build a production-style HR-to-Learning integration that
processes `new-employee-joins` and `employee-updated` events, and synchronizes a
complete HR employee snapshot through review, activation, reconciliation, and
create/update/deactivate delivery. The same runtime supports SQLite,
PostgreSQL 16, MySQL 8.0, and MariaDB 10.11 APP Databases, HMAC-verified
webhooks, separate Trigger Processing and Action Delivery, and outbound mock
mode for safe local development.

**On the roadmap:** more polling patterns, routine reads from destination
systems, and integrations beyond HR to Learning.

Bridgekit is intentionally CLI-operated: there is no built-in management UI or
extra HTTP management API to learn, host, or secure. Define the runtime through
configuration, operate it with deliberate commands, and build a separate front
end later if the client needs one. The public Engine and Baseline packages
stay host-neutral, even though the Engine privately uses Fastify for HTTP and
Bree for worker scheduling; see the [technical
architecture](./docs/technical/architecture.md) for the composition
boundaries.

## Documentation

- [Business outcomes and safeguards](./docs/business/overview.md)
- [Technical architecture and package ownership](./docs/technical/architecture.md)
- [Installation and Linux deployment](./docs/technical/installation.md)
- [Runtime operations](./docs/technical/runtime.md)
- [Documentation ownership index](./docs/README.md)
- [Generated Client Project documentation source](./docs/client-project/)
- [Package release](./docs/technical/package-release.md)
- [Architecture decisions](./docs/adr/README.md)
- [Contributor guide](./CONTRIBUTING.md)
- [Agent workflow guidance](./docs/agents/README.md)
- [Domain terminology](./GLOSSARY.md)

## Packages and ownership

Bridgekit requires Node.js 22.18.0 or newer. The coordinated release contains three public packages:

| Package | Public API | Owner |
| --- | --- | --- |
| `@niceandjunky/bridgekit-engine` | Runtime lifecycle, configuration, persistence, contribution contracts, and registries from the package root | Reusable Engine |
| `@niceandjunky/bridgekit-baseline` | Generic API and database transport primitives from the package root | Reusable Baseline |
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
a lockfile by default. Use an exact initializer version such as `@2.0.0`
instead of `@latest` when reproducibility matters.

Generated-project ownership and upgrade policy are documented in the
[installation guide](./docs/technical/installation.md)
for deterministic flags, Debian/RHEL prerequisites, and copy-ready systemd,
firewall, upgrade, and backup operations.

The initializer distributes a self-contained, audience-oriented documentation
set from the canonical [Client Project documentation](./docs/client-project/).
It includes practical extension guides for Entities, Webhooks, Sync Jobs, and
vendor adapters as well as template-specific business context.

Package consumers that already own a Node.js project can install the reusable
Engine and Baseline directly:

```bash
npm install @niceandjunky/bridgekit-engine@2.0.0 \
  @niceandjunky/bridgekit-baseline@2.0.0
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
