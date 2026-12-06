# Create Bridgekit Project

Create a standalone Bridgekit Blank Starter without cloning the Bridgekit
repository.

## Non-interactive usage

```bash
npm create @niceandjunky/bridgekit-project@0.2.0 -- \
  ./my-bridgekit-project \
  --name @acme/my-bridgekit-project \
  --display-name "My Bridgekit Project"
```

This command invokes the package's single executable. It requires a missing or
empty target directory and never overwrites an occupied directory. The
generated project receives the requested npm package name and display name.
By default it runs `npm install` and creates a lockfile.

Use `--no-install` to inspect or version the generated files before installing:

```bash
npm create @niceandjunky/bridgekit-project@0.2.0 -- \
  ./my-bridgekit-project \
  --name @acme/my-bridgekit-project \
  --display-name "My Bridgekit Project" \
  --no-install
```

The generated project contains:

- Person and Organisation Canonical Entity Definitions;
- reviewed APP Database migrations and repositories;
- a validated Engine Configuration and start/stop lifecycle;
- strict TypeScript ESM build and test configuration;
- `.env.example`, Apache-2.0 legal files, and operational guidance.

It registers no external System Connections, Sync Schedules, Sync Processes,
Events, or Action Delivery Drivers. It depends only on the supported public
Bridgekit Engine and Baseline package roots at the initializer's coordinated
version.

Run the generated project's checks with:

```bash
cd my-bridgekit-project
npm run verify
```

`npm run verify`, `npm run build`, and `npm start` are the supported local
verification and runtime path. Live outbound work is disabled by default with
`MOCK_OUTBOUND=true`.
