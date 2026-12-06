# Create Bridgekit Project

Create a standalone Bridgekit Blank Starter or complete HR/Learning Example
without cloning the Bridgekit repository.

## Interactive usage

Run the initializer without project values to choose a template and enter the
target directory, npm package name, and display name:

```bash
npm create @niceandjunky/bridgekit-project@latest
```

The interactive choices are:

1. Blank Starter
2. HR/Learning Example

## Non-interactive usage

```bash
npm create @niceandjunky/bridgekit-project@latest -- \
  --template blank \
  --name @acme/my-bridgekit-project \
  --display-name "My Bridgekit Project" \
  ./my-bridgekit-project
```

This command invokes the package's single executable. It requires a missing or
empty target directory by default and never overwrites an occupied directory
unless `--force` is supplied. The generated project receives the requested npm
package name and display name. By default it runs `npm install` and creates a
lockfile.

The default `blank` template creates a minimal Client Project. Use
`--template example` to generate the complete standalone HR/Learning Client
Project:

```bash
npm create @niceandjunky/bridgekit-project@latest -- \
  --template example \
  --name @acme/my-bridgekit-example \
  --display-name "My Bridgekit Example" \
  ./my-bridgekit-example
```

Use `--no-install` to inspect or version the generated files before installing.
This skips dependency installation and lockfile generation:

```bash
npm create @niceandjunky/bridgekit-project@latest -- \
  --template blank \
  --name @acme/my-bridgekit-project \
  --display-name "My Bridgekit Project" \
  --no-install \
  ./my-bridgekit-project
```

Add `--git` only when the generated directory should receive a new local Git
repository. No remote is configured. Git initialization is off by default.

`--force` explicitly allows generated files to replace same-named files in an
occupied directory. Unrelated files are preserved. Generation is staged before
publication, so validation or installation failures do not leave a partial new
project. Unsafe targets, including the initializer's own working tree, the
filesystem's parent paths, and symbolic-link escapes, are refused.

Both templates contain:

- Person and Organisation Canonical Entity Definitions;
- reviewed APP Database migrations and repositories;
- a validated Engine Configuration and start/stop lifecycle;
- strict TypeScript ESM build and test configuration;
- `.env.example`, Apache-2.0 legal files, and operational guidance.

The Blank Starter registers no external System Connections, Sync Schedules,
Sync Processes, Events, or Action Delivery Drivers. The Example includes the
HR/Learning webhook, TAR, APP persistence, Drivers, Sync schedules, Bootstrap,
Process Reactions, and operator CLI. Both depend only on the supported public
Bridgekit Engine and Baseline package roots at the initializer's coordinated
version.

Run the generated project's checks with:

```bash
cd my-bridgekit-project
npm run verify
```

`npm run verify`, `npm run build`, and `npm start` are the supported local
verification and runtime path. The Example runs its focused Vitest suite from
`npm run verify`. Live outbound work is disabled by default with
`MOCK_OUTBOUND=true`.
