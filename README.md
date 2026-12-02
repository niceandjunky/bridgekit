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
  packages; see the
  [ownership inventory](./docs/technical/engine-ownership-inventory.md).

## Status language

**Current** means implemented and verified. **Planned** means intended but not implemented. Both labels must stay next to the claim they qualify.

## Documentation

- [Business outcomes and safeguards](./docs/business/overview.md)
- [Technical architecture](./docs/technical/architecture.md) and [runtime operations](./docs/technical/runtime.md)
- [Engine ownership inventory and Phase 2 handover](./docs/technical/engine-ownership-inventory.md)
- [Documentation ownership index](./docs/README.md)
- [Package release, installation, and compatibility migration](./docs/technical/package-release.md)
- [Architecture decisions](./docs/adr/README.md)
- [Contributor guide](./CONTRIBUTING.md)
- [Agent workflow guidance](./docs/agents/README.md)
- [Domain terminology](./GLOSSARY.md)

## Packages and ownership

Bridgekit requires Node.js 22.18.0 or newer. The coordinated `0.2.0` release
contains:

| Package | Public API | Owner |
| --- | --- | --- |
| `@niceandjunky/bridgekit-engine` | Runtime lifecycle, configuration, persistence, contribution contracts, and registries from the package root | Reusable Engine |
| `@niceandjunky/bridgekit-baseline` | Generic API and SQLite transport primitives from the package root | Reusable Baseline |
| `bridgekit` | Legacy compatibility facade for the old combined root imports; the HR/Learning Client Project is bundled privately | Compatibility host |
| `@niceandjunky/bridgekit-example` | Private workspace; not published | HR/Learning Client Project |

The dependency direction is:

```text
Client Project -> Baseline -> Engine
compatibility bridgekit -> Client Project, Baseline, Engine
```

Engine never depends on Baseline or the Client Project. New Client Projects
must import only package roots; deep imports are unsupported.

## Install

Install the reusable Engine and Baseline from npm:

```bash
npm install @niceandjunky/bridgekit-engine@0.2.0 \
  @niceandjunky/bridgekit-baseline@0.2.0
```

Existing consumers of the combined `bridgekit` package can remain on the
compatibility facade temporarily:

```bash
npm install bridgekit@0.2.0
```

The root package remains compatible throughout the `0.2.x` line. It will not
be removed in a patch release. Removal requires a documented deprecation
notice and at least one published compatibility release before the first
release in the removal line; migrate imports to the scoped package roots
before that point.

For repository development:

```bash
git clone https://github.com/niceandjunky/bridgekit.git
cd bridgekit
npm ci
```

Copy `.env.example` and configure it using the canonical [runtime configuration and operations guide](./docs/technical/runtime.md). Build, run, integration, database-maintenance, and migration instructions live with the technical documentation rather than in this product overview.

## License

Bridgekit is licensed under the [Apache License 2.0](./LICENSE). Contributions are made under the project license; the repository license remains authoritative.
