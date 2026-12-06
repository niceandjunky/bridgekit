# `@niceandjunky/bridgekit-baseline`

Generic API and SQLite transport primitives for Bridgekit Client Projects and
Vendor Drivers.

## Install

Bridgekit Baseline 1.0.0 requires Node.js 22.18.0 or newer and the matching
Engine:

```bash
npm install @niceandjunky/bridgekit-engine@1.0.0 \
  @niceandjunky/bridgekit-baseline@1.0.0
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

The Baseline owns no concrete System fields, vendor endpoints, external schemas,
or business policy. Vendor Drivers compose these primitives with their own
wire-level and System-specific behavior.

## Engine contracts

Baseline depends on the exact matching
`@niceandjunky/bridgekit-engine` version so transport primitives and Engine
contracts stay compatible across a Bridgekit release.

## Documentation

For full architectural guides, schemas, worker mechanics, and starter templates,
see the [Bridgekit Documentation](https://github.com/niceandjunky/bridgekit).

## License

Apache-2.0. See `LICENSE` and `NOTICE` in the published package.
