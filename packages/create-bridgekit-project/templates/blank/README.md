# __DISPLAY_NAME__

This standalone Bridgekit Client Project starts with one minimal domain model:
People belong to Organisations. It uses only the public Engine and Baseline
package roots and registers no external System Connections, Sync Processes,
business Events, or Action Delivery Drivers.

## Quick start

```bash
cp .env.example .env
npm install
npm run verify
npm start
```

`npm start` builds on the compiled output, so run `npm run build` first. The
Engine owns the HTTP listener and background workers. Stop the process with
`SIGTERM` or `SIGINT`.

The default APP Database is `.data/app.db`. Its Engine-owned schema and the
reviewed Organisation and Person migrations run automatically at startup.

## Domain

- `Organisation` stores a display name.
- `Person` stores identity fields and a persistent many-to-one relationship
  to one `Organisation`.
- Repositories expose create, load, update, and soft-delete operations.

There are deliberately no external systems, schedules, sync contributions,
processes, Events, or delivery drivers. Add those Client Project contributions
through the public Engine interfaces when they are needed.

## Configuration

Copy `.env.example` to `.env` and select SQLite, MySQL, MariaDB, PostgreSQL,
or the `postgresql` alias with `APP_CONNECTION_TYPE`. Remote databases accept
the `APP_TLS_*` and `APP_POOL_*` settings shown in `.env.example`;
`APP_CONNECTION_STRING` may be relative to the process working directory for
SQLite.
`MOCK_OUTBOUND=true` keeps development and verification from making live
outbound requests.

Do not commit `.env`, local databases, credentials, `dist`, or dependency
artifacts.

## Verification

```bash
npm run type-check
npm run build
npm test
```

`npm run verify` runs those checks in order. The tests cover APP Database
creation and relationship persistence, plus Engine lifecycle start and stop.

This generated project is independent. Upgrades to Bridgekit dependencies,
migrations, and integration behavior are owned by the project maintainer;
rerunning the initializer is not an automatic migration mechanism.

For Debian/RHEL prerequisites and copy-ready systemd, environment-file, APP
Database permission, ingress, backup, shutdown, and upgrade procedures, use the
[Bridgekit installation guide](https://github.com/niceandjunky/bridgekit/blob/master/docs/technical/installation.md).
Use a dedicated operating-system account and make the APP Database directory
writable only to that account. A service deployment must send `SIGTERM` and
stop the service before taking a closed-database backup.

The starter files are provided under Apache-2.0. Licensing and ownership of
later project-specific additions remain your responsibility.
