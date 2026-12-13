# Bridgekit Installation

> **Audience:** People creating a Bridgekit Client Project, Linux operators
> deploying one generated project, package consumers, and Bridgekit
> contributors.

Bridgekit requires Node.js 22.18.0 or newer. The public path for a new Client
Project is the initializer. Cloning the Bridgekit monorepo is a contributor
workflow, not a prerequisite for an installed Client Project.

Generated projects own a self-contained documentation set. Its canonical source
and template composition contract live in
[`docs/client-project`](../client-project/README.md); operators should use the
copy included in their generated project.

## Choose an installation path

| Audience | Public path |
| --- | --- |
| New Client Project owner | Run the initializer and choose **Blank Starter** or **HR/Learning Example** |
| Existing Node.js project owner | Install the public Engine and Baseline package roots |
| Linux operator | Deploy a reviewed build of an independently owned generated project |
| Engine, Baseline, or initializer maintainer | Clone the monorepo and install its workspaces |

The root repository and `@niceandjunky/bridgekit-example` workspace are
private contributor surfaces. The Example initializer template creates a
standalone public-package composition; no private `bridgekit-example` package
is installed.

## Create a Client Project

Run the initializer:

```bash
npm create @niceandjunky/bridgekit-project@latest
```

The interactive flow asks for:

1. the target directory;
2. **Blank Starter** or **HR/Learning Example**;
3. the generated npm package name;
4. the generated display name.

The **Blank Starter** provides the minimal Client Project and domain
scaffolding. The **HR/Learning Example** generates a complete standalone
HR-to-Learning integration, including webhook handling, TAR persistence,
Drivers, Sync, schedules, Bootstrap, and the operator CLI. Both use only the
supported public Engine and Baseline package roots.

For deterministic automation, provide every project value:

```bash
npm create @niceandjunky/bridgekit-project@latest -- \
  ./my-bridgekit-project \
  --name @acme/my-bridgekit-project \
  --display-name "My Bridgekit Project" \
  --template blank
```

Use `--template example` for the HR/Learning Example. In a non-interactive
context, the directory, `--name`, `--display-name`, and `--template` are all
required.

By default, the target directory must be missing or empty. The initializer
stages generation, then runs `npm install` and creates the generated project's
`package-lock.json`.

Supported deterministic options are:

| Option | Behavior |
| --- | --- |
| `--template blank\|example` | Select the Blank Starter or HR/Learning Example |
| `--directory`, `--dir` | Select the target directory instead of a positional directory |
| `--no-install` | Generate files without dependency installation or lockfile creation |
| `--install` | Explicitly install dependencies and create the lockfile; this is the default |
| `--git` | Initialize a local Git repository after generation; no remote is added |
| `--force` | Replace same-named generated non-documentation files in an occupied directory; unrelated files remain and existing generated documentation is never overwritten |

Use an exact initializer release when the selected version must be recorded:

```bash
npm create @niceandjunky/bridgekit-project@1.0.1 -- \
  ./my-bridgekit-project \
  --name @acme/my-bridgekit-project \
  --display-name "My Bridgekit Project" \
  --template blank
```

The generated manifest pins Engine and Baseline to that initializer's
coordinated version. `@latest` selects the newest initializer; an exact
initializer tag fixes both that selection and the generated dependency
versions. The generated lockfile then records the resolved graph. If
`--no-install` is used, the project owner must run `npm install` before using
the project and commit the resulting lockfile when reproducible installation
is required.

## Supported APP and external databases

Both generated templates support these Current database options:

| Database | Minimum supported server | APP Database | External System database |
| --- | --- | --- | --- |
| SQLite | Supplied by the supported runtime dependency | Yes | Yes, when the Client Project registers a matching driver |
| PostgreSQL | 16 | Yes | Yes |
| MySQL | 8.0 | Yes | Yes |
| MariaDB | 10.11 | Yes | Yes |

Use `postgres` as the canonical Connection Type. `postgresql` is also accepted
as an input alias and normalizes to `postgres`. APP connections require a
database Connection Type and never accept `api`. External Systems can select a
database type or `api`.

Remote connection strings must be complete URLs containing a matching scheme,
host, database, username, and password. TLS and pool configuration remain in
the explicit `APP_*` or `<SYSTEM>_*` variables rather than database URL
parameters. The defaults are TLS disabled, certificate verification enabled
when TLS is enabled, a five-connection pool, a 5000 ms acquisition timeout,
and a 30000 ms idle timeout per process or worker.

## Verify a generated project

For either template:

```bash
cd my-bridgekit-project
npm run verify
```

`npm run verify` runs strict type-checking, builds the project, and runs its
tests. To start after verification:

```bash
cp .env.example .env
npm start
```

The generated project is independent after creation. Its owner is responsible
for reviewing and applying future Engine, Baseline, TypeScript, migration, and
integration changes. Re-running the initializer is not an automatic upgrade or
migration mechanism.

## Linux prerequisites

These examples cover common Debian-family and RHEL-family hosts with systemd.
They are a baseline, not an exhaustive distribution, container, cloud, or
organization-policy guide. Obtain Node.js 22.18.0 or newer from your
organization's approved package source; distribution default versions may be
older.

Debian-family build and source prerequisites:

```bash
sudo apt-get update
sudo apt-get install -y ca-certificates curl git build-essential python3
```

RHEL-family build and source prerequisites:

```bash
sudo dnf install -y ca-certificates curl git python3
sudo dnf group install -y "Development Tools"
```

Git is needed to create and manage a generated project's repository; the
compiler and Python packages support npm dependencies that need a native
build when a compatible prebuilt binary is unavailable. Verify the selected
Node.js and npm before generating or deploying:

```bash
node --version
npm --version
```

The Node.js version must be `v22.18.0` or newer.

## Deploy a generated project with systemd

The generated project, not the Bridgekit monorepo, is the deployment unit. Build
and review it in your normal delivery pipeline, then copy its reviewed artifact
to the host. The example below assumes:

- the project is installed at `/opt/my-bridgekit-project`;
- its environment file is `/etc/bridgekit/my-bridgekit-project.env`;
- the dedicated account is `bridgekit`;
- the APP Database is `/var/lib/my-bridgekit-project/app.db`.

Create the account, project, data, and environment directories:

```bash
sudo useradd --system --home-dir /var/lib/my-bridgekit-project \
  --shell /usr/sbin/nologin bridgekit
sudo install -d -o root -g root /opt/my-bridgekit-project
sudo install -d -o bridgekit -g bridgekit \
  -m 0700 /var/lib/my-bridgekit-project
sudo install -d -o root -g bridgekit \
  -m 0750 /etc/bridgekit
```

After installing the reviewed build and production dependencies under `/opt`,
copy the example environment into the protected location and edit it with
`sudoedit`:

```bash
sudo install -o root -g bridgekit -m 0640 \
  /opt/my-bridgekit-project/.env.example \
  /etc/bridgekit/my-bridgekit-project.env
sudoedit /etc/bridgekit/my-bridgekit-project.env
```

At minimum, set:

- `NODE_ENV=production`;
- an APP connection, for example
  `APP_CONNECTION_TYPE=sqlite` and
  `APP_CONNECTION_STRING=/var/lib/my-bridgekit-project/app.db`, or a complete
  remote `APP_CONNECTION_STRING`;
- the integration-specific System Connection variables;
- a production webhook secret and `HMAC_VERIFY=true` when the selected template
  exposes HMAC-protected ingestion;
- `MOCK_OUTBOUND=false` only after the real destination is configured and the
  project is ready for live delivery.

Keep secrets in the environment file, not in Git or the source artifact. Exact
configuration semantics remain owned by the
[runtime configuration guide](./runtime.md#configuration).

For a remote APP Database, provision the selected database and credentials
outside Bridgekit. Confirm that the Engine account can create and update its
APP-owned schema and apply migrations. Bridgekit never creates or migrates an
external System schema.

Create `/etc/systemd/system/my-bridgekit-project.service`:

```ini
[Unit]
Description=My Bridgekit Project
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=bridgekit
Group=bridgekit
WorkingDirectory=/opt/my-bridgekit-project
EnvironmentFile=/etc/bridgekit/my-bridgekit-project.env
ExecStart=/usr/bin/npm start
Restart=on-failure
RestartSec=5
KillSignal=SIGTERM
TimeoutStopSec=60
UMask=0077
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=full
ProtectHome=true
ReadWritePaths=/var/lib/my-bridgekit-project

[Install]
WantedBy=multi-user.target
```

Adjust `/usr/bin/npm` if `command -v npm` reports a different managed path.
Enable and inspect the service:

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now my-bridgekit-project
sudo systemctl status my-bridgekit-project
sudo journalctl -u my-bridgekit-project -n 100
```

systemd sends `SIGTERM` on `systemctl stop` or
`systemctl restart`. The generated process follows the
[canonical shutdown contract](./runtime.md#shutdown-and-failures).

## APP Database operations and backups

Only the service account needs APP Database write access. The environment file
and data directory shown above keep credentials root-managed and writable data
owned by `bridgekit`.

Stop Bridgekit before a file-copy backup:

```bash
sudo systemctl stop my-bridgekit-project
sudo -u bridgekit cp \
  /var/lib/my-bridgekit-project/app.db \
  /var/lib/my-bridgekit-project/app.db.backup.$(date +%Y%m%d-%H%M%S)
sudo systemctl start my-bridgekit-project
```

Copy the backup to the organization's protected backup storage and test
restoration. Pending migrations run during startup, so a binary or schema
backup must remain compatible with the reviewed release and restore plan.

For PostgreSQL, MySQL, or MariaDB APP Databases, stop live Bridgekit processes
when a consistent closed-runtime restore point is required, then use the
database deployment's reviewed `pg_dump` or logical-backup procedure. Protect
credentials and dumps as APP data. A remote backup must include all Engine and
Client Project tables, not only the external System schema.

The operator CLI can inspect any supported APP Database without running
migrations or mutating state. State-changing CLI operations use the normal
writable APP connection. `SIGTERM` is the clean shutdown contract: the Engine
closes Fastify, Bree workers, external Database Adapters, and finally the APP
Database.

Automatic SQLite-to-remote APP data transfer is deferred. Pointing a new
release at an empty remote database runs migrations but does not copy the old
SQLite history. Treat APP target changes as deliberate backup and reviewed
transfer or restore work. Do not silently accept a freshly migrated empty
database as though it were the previous authoritative history.

## Ingress and firewall

The generated runtime provides Fastify's HTTP listener and binds to all host
interfaces by default. Restrict ingress before receiving untrusted traffic.
A normal deployment permits the Node.js port only from a trusted reverse proxy,
load balancer, or source network; it should not expose port 3000 directly to
the internet.

For example, a host using `ufw` can permit the default port from one trusted
proxy:

```bash
sudo ufw allow from 192.0.2.10 to any port 3000 proto tcp
```

A host using firewalld can use a similarly restricted rich rule. Apply the
organization's actual network model, cloud security groups, and proxy/TLS
policy instead of copying the placeholder address literally. Keep
`GET /health` available to the trusted health checker and apply HMAC policy
from the [webhook contract](./webhooks.md) before public webhook ingress.

## Upgrade a generated project

The generated project owner controls every upgrade. For production:

1. update the generated manifest and lockfile in the project repository;
2. review release notes and migration requirements;
3. run `npm ci`, `npm run verify`, and the project's integration checks;
4. build a reviewed deployment artifact;
5. stop the service and take an APP Database backup for the selected database;
6. replace the reviewed artifact under `/opt`;
7. start the service and verify logs and `GET /health`.

If an upgrade changes the APP Connection Type, follow a reviewed APP data
transfer or recovery plan before startup. There is no automatic SQLite-to-remote
transfer utility in the Current release.

Do not rerun the initializer over the deployed project as an upgrade step.
`--force` is for controlled file generation, not an application or database
migration strategy.

## Install public packages in an existing project

An existing project that intentionally owns its own composition can install
the supported package roots directly:

```bash
npm install @niceandjunky/bridgekit-engine@1.0.1 \
  @niceandjunky/bridgekit-baseline@1.0.1
```

Import package roots rather than implementation paths:

```ts
import {
  createEngine,
  defineEngineConfiguration,
} from '@niceandjunky/bridgekit-engine';
import {
  ApiDriver,
  SqliteDriver,
} from '@niceandjunky/bridgekit-baseline';
```

The package consumer owns project structure, lockfile, runtime configuration,
migrations, verification, and upgrades. See the
[technical architecture](./architecture.md), [runtime guide](./runtime.md),
and [package release guide](./package-release.md).

## Install the monorepo for contribution

Engine, Baseline, initializer, template, and local Example development uses the
monorepo:

```bash
git clone https://github.com/niceandjunky/bridgekit.git
cd bridgekit
npm ci
```

Verify contributor changes with:

```bash
npm run type-check
npm run lint
MOCK_OUTBOUND=true npm run test:run
```

Package release work also follows the scoped proof in the
[contributor guide](../../CONTRIBUTING.md#package-release) and
[package release guide](./package-release.md). Never publish, rename, or
substitute a package to bypass Engine-to-Baseline release ownership.
