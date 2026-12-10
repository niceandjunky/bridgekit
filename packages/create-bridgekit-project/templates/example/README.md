# __DISPLAY_NAME__

This standalone HR/Learning Client Project is composed from the
public Bridgekit Engine and Baseline package roots. It demonstrates a complete
HR-to-Learning integration without publishing a private runtime package.

Mock Outbound Mode is enabled in `.env.example`, so the default local project
records the same Trigger, Action, and Result lifecycle while simulating external
delivery with `200 OK`.

## Quick start

```bash
cp .env.example .env
npm install
npm run type-check
npm run build
npm test
npm run dev
```

The APP Database defaults to `./.data/app.db`. The directory is created by the
SQLite driver when the Engine starts. SQLite, PostgreSQL 16, MySQL 8.0, and
MariaDB 10.11 are Current APP options. Select one with `APP_CONNECTION_TYPE`,
use a complete URL for a remote database, and configure `APP_TLS_*` and
`APP_POOL_*` as needed. `postgresql` is accepted as an alias for `postgres`.

## Architecture

The template keeps the Client Project, Baseline, and Engine dependency direction:

```text
Client Project
  |-- @niceandjunky/bridgekit-engine
  `-- @niceandjunky/bridgekit-baseline
                         `-- @niceandjunky/bridgekit-engine
```

The Client Project owns:

- HR and Learning System contracts;
- Person and Employee APP entities, migrations, and repositories;
- HR polling, Learning delivery, reconciliation, and absence policy;
- the `hr-employees-learning` Sync schedule and required-once Bootstrap;
- the reviewed `sync` operator CLI.

The Engine owns HTTP hosting, TAR persistence, worker lifecycle, generic Sync
mechanics, retries, cleanup, and delivery coordination. The Baseline owns
generic HTTP and asynchronous SQLite, MySQL, MariaDB, and PostgreSQL transport
capabilities. A Database Adapter supplies a normalized session; the Client
Project's Action Delivery Driver still owns every external System query.

## Concrete Sync process

```text
Source System: HR
Destination System: Learning
Canonical Entity: Employee
Recurrence: daily at 01:00 UTC
Bootstrap policy: required-once
```

Inspect schedules and Bootstrap state after building:

```bash
npm run sync -- schedule inspect --process hr-employees-learning
npm run sync -- bootstrap status --process hr-employees-learning
```

Every operator command requires `--process`. Supported command groups are:

```text
sync schedule inspect
sync schedule enable
sync schedule disable --confirm
sync schedule run-now

sync bootstrap status
sync bootstrap cases
sync bootstrap refresh --source | --target
sync bootstrap approve-all
sync bootstrap approve
sync bootstrap reject
sync bootstrap classify --classification UNMANAGED
sync bootstrap apply --confirm
```

Use `--json` for structured output. `schedule run-now` durably accepts work but
does not execute it in the command. `bootstrap apply` completes durable
activation but does not prove that Action Delivery has finished.
`bootstrap approve-all` is a review-only convenience command that accepts
definite proposals without replacing prior operator decisions or choosing
ambiguous candidates. It does not require `--confirm`, activate Bootstrap, or
emit Actions; unresolved cases still require individual review before
`bootstrap apply --confirm`.

## External System Connections

External connections are opt-in. Configure one branch for each System:

- SQLite: set the System `CONNECTION_TYPE` and `CONNECTION_STRING`.
- MySQL, MariaDB, or PostgreSQL: set the System `CONNECTION_TYPE`, a complete
  matching database URL, and any `<SYSTEM>_TLS_*` or `<SYSTEM>_POOL_*` policy.
- API: set the System `CONNECTION_TYPE`, `API_URL`, and `API_TOKEN`.

Leave the other branch blank. Set `MOCK_OUTBOUND=false` only after both the
selected connection and real destination credentials are ready. HR webhook
HMAC verification is disabled for the default local configuration; enable it
and provide `HR_WEBHOOK_SECRET` for non-local deployments.

Do not add credentials to `.env.example` or commit `.env`.

The selected APP Database is the sole authoritative history. Changing from
SQLite to a fresh remote database does not transfer existing records.
Automatic SQLite-to-remote APP data transfer is deferred; make target changes
only with an explicit backup and reviewed transfer or restore plan.

## Verification and operations

`npm test` runs focused Client Project tests for contribution registration,
System registry behavior, Employee contracts, and the Learning Drivers.
`npm run type-check` and `npm run build` verify strict ESM TypeScript
compilation. Production startup uses `npm start`.

For a service deployment, run the project as a dedicated user with write access
to the APP Database, provide environment values outside the source tree, and
stop the process with `SIGTERM` so the Engine closes workers and database
resources cleanly. Use the selected database's consistent backup procedure:
SQLite backup for the file, `pg_dump` for PostgreSQL, or a reviewed logical
backup for MySQL/MariaDB. Retain the complete Engine and Client APP schema.

This generated project is independent. Upgrades to Engine, Baseline, migrations,
or project behavior are owned by its maintainer; rerunning the initializer is
not an automatic migration mechanism.

For Debian/RHEL prerequisites and copy-ready systemd, environment-file, APP
Database permission, ingress, backup, shutdown, and upgrade procedures, use the
[Bridgekit installation guide](https://github.com/niceandjunky/bridgekit/blob/master/docs/technical/installation.md).
Use a dedicated operating-system account and make the APP Database location
available only to the authorized account. A service deployment must send
`SIGTERM`; stop the service before a closed-database backup or restore.

The copied Bridgekit starter files retain Apache-2.0 licensing. Licensing and
ownership of your own integration additions remain your responsibility.
