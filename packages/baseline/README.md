# `@niceandjunky/bridgekit-baseline`

Generic API and database transport primitives for Bridgekit Client Projects and
Vendor Drivers.

## Install

Bridgekit Baseline requires Node.js 22.18.0 or newer and the matching Engine:

```bash
npm install @niceandjunky/bridgekit-engine@1.0.1 \
  @niceandjunky/bridgekit-baseline@1.0.1
```

Most Client Projects should start with the public
[`npm create @niceandjunky/bridgekit-project@latest`](https://github.com/niceandjunky/bridgekit/blob/master/docs/technical/installation.md)
initializer. Direct package installation is appropriate when you already own
the Client Project structure. Monorepo cloning is reserved for Bridgekit
contributors and package development.

## Supported import

Import the supported API from the package root:

```ts
import {
  ApiDriver,
  createDatabaseAdapter,
  SqliteDriver,
  staticBearerAuthentication,
} from '@niceandjunky/bridgekit-baseline';
```

The package does not publish or support deep import paths.

## Public capabilities

- **API execution:** authenticated requests, response decoding, explicit mock
  behavior, timeout handling, and vendor-specific request preparation.
- **Pagination:** page-number, offset/limit, and next-link policies.
- **Response classification:** success, retryable failure, terminal failure,
  and rate-limit retry hints.
- **Authentication:** static bearer and OAuth access-token providers.
- **SQLite execution:** transactional operations plus normalized open, busy,
  locked, and operation failure outcomes.
- **Asynchronous database sessions:** one execution and transaction contract
  for SQLite, MySQL, MariaDB, and PostgreSQL, including bounded pools, typed
  TLS, normalized values and affected rows, health checks, clean shutdown,
  and redacted classified failures.

The Baseline owns no concrete System fields, vendor endpoints, external schemas,
or business policy. Vendor Drivers compose these primitives with their own
wire-level and System-specific behavior.

Create a long-lived database session from validated Engine configuration:

```ts
const database = await createDatabaseAdapter({
  type: 'postgres',
  connectionString:
    'postgres://app:password@database.example.test/bridgekit',
  tls: {
    enabled: true,
    rejectUnauthorized: true,
    caFile: '/run/secrets/database-ca.pem',
  },
  pool: {
    maxConnections: 5,
    acquisitionTimeoutMs: 5000,
    idleTimeoutMs: 30000,
  },
});

await database.health();
const result = await database.execute(
  'SELECT id, active, metadata FROM records WHERE active = $1',
  [true],
);
await database.close();
```

Each Engine process or worker owns its configured pool. Call `close()` during
shutdown; a closed session rejects new work. Connection credentials, TLS file
contents, and raw driver details are not exposed by adapter failures.

## Engine contracts

Baseline depends on the exact matching
`@niceandjunky/bridgekit-engine` version so transport primitives and Engine
contracts stay compatible across a Bridgekit release.

## Documentation

For full architectural guides, schemas, worker mechanics, and starter templates,
see the [Bridgekit Documentation](https://github.com/niceandjunky/bridgekit).

## License

Apache-2.0. See `LICENSE` and `NOTICE` in the published package.
