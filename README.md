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
  host-neutral. The physical package or repository split is deferred; see the
  [Phase 1 ownership inventory](./docs/technical/engine-ownership-inventory.md).

## Status language

**Current** means implemented and verified. **Planned** means intended but not implemented. Both labels must stay next to the claim they qualify.

## Documentation

- [Business outcomes and safeguards](./docs/business/overview.md)
- [Technical architecture](./docs/technical/architecture.md) and [runtime operations](./docs/technical/runtime.md)
- [Engine ownership inventory and Phase 2 handover](./docs/technical/engine-ownership-inventory.md)
- [Documentation ownership index](./docs/README.md)
- [Architecture decisions](./docs/adr/README.md)
- [Contributor guide](./CONTRIBUTING.md)
- [Agent workflow guidance](./docs/agents/README.md)
- [Domain terminology](./GLOSSARY.md)

## Install

Bridgekit requires Node.js 20 or newer.

```bash
git clone https://github.com/niceandjunky/bridgekit.git
cd bridgekit
npm install
```

Copy `.env.example` and configure it using the canonical [runtime configuration and operations guide](./docs/technical/runtime.md). Build, run, integration, and database-maintenance instructions live with the technical documentation rather than in this product overview.

## License

Bridgekit is licensed under the [Apache License 2.0](./LICENSE). Contributions are made under the project license; the repository license remains authoritative.
