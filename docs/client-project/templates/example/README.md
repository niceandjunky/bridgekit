# __DISPLAY_NAME__

This standalone Client Project demonstrates how an example business keeps its
employee records aligned between an HR System and a Learning System. It uses
the public Bridgekit Engine and Baseline package roots and is not a dependency
on the Bridgekit example workspace.

Mock Outbound Mode is enabled in `.env.example`, so local development records
the same Trigger, Action, and Result lifecycle while simulating external
delivery.

## Quick start

```bash
cp .env.example .env
npm install
npm run verify
npm run dev
```

The APP Database defaults to `./.data/app.db`. SQLite, PostgreSQL 16, MySQL
8.0, and MariaDB 10.11 are supported APP options. Select one through the
environment configuration and use a complete URL for remote databases.

## Example scope

The project includes:

- `Person` and `Employee` canonical APP Entities;
- HR System `new-employee-joins` and `employee-updated` Events;
- a daily `hr-employees-learning` Sync Job and required-once Bootstrap review;
- HR System source/snapshot behavior and Learning System delivery; and
- an operator CLI for schedules and Bootstrap.

Inspect the documented process:

```bash
npm run sync -- schedule inspect --process hr-employees-learning
npm run sync -- bootstrap status --process hr-employees-learning
```

Operator commands that start or apply durable work do not prove downstream
delivery has completed. Inspect Actions and Results after the run.

## Documentation

- [Example business workflow](./docs/business/README.md)
- [Technical extension guides](./docs/technical/README.md)
- [Agent guidance](./docs/agents/README.md)
- [Project decisions](./docs/adr/README.md)
- [Domain terminology](./GLOSSARY.md)

## Configuration and safety

External connections are opt-in. Select one supported System branch at a time,
keep credentials out of source control, and set `MOCK_OUTBOUND=false` only when
the connection and destination credentials are ready. Enable HR Webhook HMAC
verification and provide its secret outside local configuration for non-local
deployments.

The APP Database is authoritative. Changing from SQLite to a fresh remote
database requires an explicit backup and reviewed transfer or restore plan.

## Verification and ownership

```bash
npm run verify
```

Tests exercise contribution registration, System behavior, Employee contracts,
Drivers, and the durable workflow. For service deployment, use a dedicated
account, protect the APP Database, and stop the process with `SIGTERM`.

This generated project is independently owned. Upgrades to dependencies,
migrations, integration behavior, and documentation are controlled by its
maintainer; rerunning the initializer is not an upgrade mechanism. The starter
files retain Apache-2.0 licensing.
