# Bridgekit Installation

> **Audience:** Example Project end users, Client Project developers, and
> Bridgekit Engine and Baseline contributors installing on Linux.

Bridgekit requires Node.js 22.18.0 or newer. The commands below cover standard
Debian-family and RHEL-family installations and a normal systemd host. They are
a supported baseline, not an exhaustive guide to Linux distributions,
containers, firewalls, service-account policy, or organization-specific
package repositories.

## Choose the installation path

| Audience | Installation |
| --- | --- |
| Example Project end user | Clone this repository and deploy the private root runtime |
| Client Project developer | Install the public Engine and Baseline packages into a separate Node.js project |
| Engine or Baseline package developer | Clone the monorepo and install its npm workspaces |

The `@niceandjunky/bridgekit-example` workspace and repository root are
private. They are not npm installation targets. The Example Project is
installed from its source repository and supplies the concrete HR/Learning
composition.

## Common Linux prerequisites

Use your organization's approved package source for Node.js 22.18.0 or newer.
If it uses NodeSource, the standard Debian-family installation is:

```bash
sudo apt-get update
sudo apt-get install -y ca-certificates curl git build-essential python3
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs
```

For RHEL-family systems using NodeSource:

```bash
sudo dnf install -y ca-certificates curl git python3
sudo dnf group install -y "Development Tools"
curl -fsSL https://rpm.nodesource.com/setup_22.x | sudo bash -
sudo dnf install -y nodejs
```

The C/C++ build tools and Python are prerequisites for rebuilding native npm
dependencies such as SQLite drivers when a compatible prebuilt binary is not
available. Verify the runtime before continuing:

```bash
node --version
npm --version
```

The Node version must report `v22.18.0` or newer. These instructions assume
systemd is the service manager and that `node` and `npm` are available from
`/usr/bin`.

## Install the Example Project for an end user

The Example Project is the reference HR/Learning deployment. Clone a reviewed
release tag when one is available; for the latest source, clone the default
branch.

Create a dedicated, non-login account and install the source under `/opt`:

```bash
sudo useradd --system --home-dir /opt/bridgekit \
  --shell /usr/sbin/nologin bridgekit
sudo install -d -o bridgekit -g bridgekit /opt/bridgekit
sudo -u bridgekit git clone \
  https://github.com/niceandjunky/bridgekit.git /opt/bridgekit
cd /opt/bridgekit
```

To deploy a reviewed release, pin it before installing dependencies. Replace
the example with the exact tag selected for the deployment:

```bash
BRIDGEKIT_RELEASE_TAG=v0.2.0
sudo -u bridgekit git fetch --tags
sudo -u bridgekit git switch --detach "$BRIDGEKIT_RELEASE_TAG"
```

Skip that pinning step only when deliberately deploying the latest default
branch. Install the locked dependencies and build:

```bash
sudo -u bridgekit npm ci
sudo -u bridgekit npm run build
sudo -u bridgekit mkdir -p .data
sudo -u bridgekit cp .env.example .env
sudo chmod 600 /opt/bridgekit/.env
```

Edit `/opt/bridgekit/.env` with `sudoedit` and at minimum set:

- `NODE_ENV=production`;
- `APP_CONNECTION_TYPE=sqlite`;
- an `APP_CONNECTION_STRING` writable by the service account, such as
  `./.data/app.db`;
- the required external System Connection variables for the integration;
- a production `HR_WEBHOOK_SECRET`, while leaving `HMAC_VERIFY=true`.

Use the [runtime configuration table](./runtime.md#configuration) for every
variable and the [webhook contract](./webhooks.md) for signature requirements.
Keep credentials in `/opt/bridgekit/.env` and do not add them to the repository.

Start one foreground session to validate the build and configuration:

```bash
cd /opt/bridgekit
sudo -u bridgekit npm start
```

Stop that session after startup succeeds. Bridgekit listens on port 3000 and,
by default, accepts connections on all host interfaces. Restrict ingress with
the host firewall, security group, or a reverse proxy before exposing the
deployment.

### systemd service

Create `/etc/systemd/system/bridgekit.service`:

```ini
[Unit]
Description=Bridgekit Example Project
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=bridgekit
Group=bridgekit
WorkingDirectory=/opt/bridgekit
ExecStart=/usr/bin/npm start
Restart=on-failure
RestartSec=5
Environment=NPM_CONFIG_CACHE=/var/cache/bridgekit
CacheDirectory=bridgekit
UMask=0077
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=full
ReadWritePaths=/opt/bridgekit/.data

[Install]
WantedBy=multi-user.target
```

Reload systemd and enable the service:

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now bridgekit
sudo systemctl status bridgekit
```

Read application output from the journal:

```bash
sudo journalctl -u bridgekit -n 100
```

Before an upgrade, stop the service and back up the configured APP Database
while it is closed. Then deploy the reviewed release tag, install from the
lockfile, build, and restart:

```bash
sudo systemctl stop bridgekit
sudo -u bridgekit cp /opt/bridgekit/.data/app.db \
  /opt/bridgekit/.data/app.db.backup.$(date +%Y%m%d-%H%M%S)
BRIDGEKIT_RELEASE_TAG=v0.2.0
sudo -u bridgekit git -C /opt/bridgekit fetch --tags
sudo -u bridgekit git -C /opt/bridgekit switch \
  --detach "$BRIDGEKIT_RELEASE_TAG"
sudo -u bridgekit npm --prefix /opt/bridgekit ci
sudo -u bridgekit npm --prefix /opt/bridgekit run build
sudo systemctl start bridgekit
```

Pending migrations run during startup. Consult the
[runtime operations guide](./runtime.md) for APP Database backup, lifecycle,
worker, retention, and shutdown details.

## Install public packages for Client Project development

Create a separate repository for the Client Project. Do not develop it by
modifying the private Example workspace or importing unsupported package
paths.

```bash
mkdir my-client-project
cd my-client-project
npm init -y
npm pkg set type=module engines.node=">=22.18.0"
npm install @niceandjunky/bridgekit-engine@0.2.0 \
  @niceandjunky/bridgekit-baseline@0.2.0
npm install --save-dev typescript @types/node
```

The supported entry points are package roots:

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

Use the [technical architecture](./architecture.md), public
[Engine package](../../packages/engine/README.md), and
[Baseline package](../../packages/baseline/README.md) references to compose an
Integration Definition and System Contributions. Runtime configuration,
worker ownership, migrations, TAR logging, and lifecycle boundaries remain
Engine responsibilities; Client Projects contribute their concrete
integration behavior.

Client Projects should verify a clean install from the lockfile before
deployment:

```bash
npm ci
npm run type-check
npm run build
npm test
```

The exact type-check, build, and test script names are owned by the Client
Project.

## Install the monorepo for Engine and Baseline development

Clone the repository, then install all workspaces from the root lockfile:

```bash
git clone https://github.com/niceandjunky/bridgekit.git
cd bridgekit
npm ci
npm run build:engine
npm run build:baseline
```

Build and verify the packages from the repository root:

```bash
npm run type-check
npm run lint
MOCK_OUTBOUND=true npm run test:run
```

Engine and Baseline changes follow the package dependency direction
`Client Project -> Baseline -> Engine`. Baseline pins the exact matching Engine
version. Do not publish, rename, or substitute one package to bypass that
relationship.

For local Example Project runtime development, copy `.env.example` to `.env`
and follow the [runtime configuration guide](./runtime.md). Contributors must
also follow the [contributor guide](../../CONTRIBUTING.md), including its
issue, branch, verification, and release rules.
