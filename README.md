# Bridgekit

> **Audience:** Product stakeholders, operators, integrators, and contributors choosing whether and how to install Bridgekit.

Bridgekit is a CLI-operated integration runtime. It receives CloudEvents webhooks, records the Trigger-Action-Result (TAR) lifecycle in an authoritative APP Database, and delivers registered destination Actions asynchronously.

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
- [Runtime operations](./docs/technical/runtime.md)
- [Documentation ownership index](./docs/README.md)
- [Package release and installation](./docs/technical/package-release.md)
- [Architecture decisions](./docs/adr/README.md)
- [Contributor guide](./CONTRIBUTING.md)
- [Agent workflow guidance](./docs/agents/README.md)
- [Domain terminology](./GLOSSARY.md)

## Packages and ownership

Bridgekit requires Node.js 22.18.0 or newer. The coordinated `0.2.0` release contains two public packages:

| Package | Public API | Owner |
| --- | --- | --- |
| `@niceandjunky/bridgekit-engine` | Runtime lifecycle, configuration, persistence, contribution contracts, and registries from the package root | Reusable Engine |
| `@niceandjunky/bridgekit-baseline` | Generic API and SQLite transport primitives from the package root | Reusable Baseline |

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

Choose the installation path for your audience:

- [Example Project end users](./docs/technical/installation.md#install-the-example-project-for-an-end-user)
  (including Debian, RHEL, and systemd setup);
- [Client Project developers](./docs/technical/installation.md#install-public-packages-for-client-project-development);
- [Engine and Baseline package developers](./docs/technical/installation.md#install-the-monorepo-for-engine-and-baseline-development).

Client Projects install the reusable Engine and Baseline from npm:

```bash
npm install @niceandjunky/bridgekit-engine@0.2.0 \
  @niceandjunky/bridgekit-baseline@0.2.0
```

The repository root and `@niceandjunky/bridgekit-example` are private. They
provide the concrete Example Project runtime but are not public package
surfaces. New Client Projects install the two scoped packages and compose
their own Integration Definition.

For repository development:

```bash
git clone https://github.com/niceandjunky/bridgekit.git
cd bridgekit
npm ci
```

Copy `.env.example` and configure it using the canonical [runtime configuration and operations guide](./docs/technical/runtime.md). Build, run, integration, database-maintenance, and migration instructions live with the technical documentation rather than in this product overview.

## License

Bridgekit is licensed under the [Apache License 2.0](./LICENSE). Contributions are made under the project license; the repository license remains authoritative.
