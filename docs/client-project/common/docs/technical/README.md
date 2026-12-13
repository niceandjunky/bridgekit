# Technical Documentation

> **Audience:** Engineers, integrators, operators, and AI agents extending or
> operating this Client Project.

This section is a practical guide to the project-owned extension points. Start
with the track that owns the change, then follow its verification recipe.

| Track | Use it for |
| --- | --- |
| [Entities](./entities.md) | Canonical domain models, identity, migrations, repositories, and mappings |
| [Webhooks](./webhooks.md) | Inbound Events, validation, registration, and external delivery |
| [Sync Jobs](./sync-jobs.md) | Scheduled source snapshots, reconciliation, Bootstrap, and operation |
| [Vendor-specific adapters](./vendor-adapters.md) | Vendor APIs, source databases, destination databases, Drivers, and connection selection |

Client Project behavior should be composed through the supported public Engine
and Baseline package roots. Engine internals are not extension surfaces. Add
project-specific environment variables through the environment schema and test
them at the Client Project boundary.

## Verification

Run the smallest focused tests while developing:

```bash
MOCK_OUTBOUND=true npx vitest run <path-to-test-file>
```

Then verify the whole generated project:

```bash
npm run verify
```

`MOCK_OUTBOUND=true` records the same durable lifecycle while simulating
successful outbound delivery; it does not prove a live vendor connection.
