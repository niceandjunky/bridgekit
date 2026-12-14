# `@niceandjunky/bridgekit-engine`

Public Engine Configuration and Host Contribution contracts for Bridgekit
Client Projects.

## Install

Bridgekit Engine 1.x.x requires Node.js 22.18.0 or newer:

```bash
npm install @niceandjunky/bridgekit-engine@latest
```

`@niceandjunky/bridgekit-engine` is the first package in each coordinated
Bridgekit release. The matching Baseline package is published only after this
Engine version is available on npm.

Most Client Projects should start with the public
[`npm create @niceandjunky/bridgekit-project@latest`](https://github.com/niceandjunky/bridgekit/blob/master/docs/technical/installation.md)
initializer. Direct package installation is appropriate when you already own
the Client Project structure. Monorepo cloning is reserved for Bridgekit
contributors and package development.

## Supported import

Import the supported API from the package root:

```ts
import {
  createEngine,
  defineEngineConfiguration,
  defineHostContribution,
} from '@niceandjunky/bridgekit-engine';
```

The package does not publish or support deep import paths.

## Public values

- **Configuration:** `defineEngineConfiguration`,
  `validateEngineConfiguration`, `validateEngineConnectionReferences`.
- **Runtime lifecycle:** `createEngine` constructs an Engine that exposes
  `start()`, `stop()`, configuration, and the bound HTTP base URL when an HTTP
  role is active.
- **Host Contribution:** `defineHostContribution`,
  `defineIntegrationDefinition`, `getEntityPersistenceContribution`,
  `validateHostContribution`, `validateHostDriverContributions`.
- **Definitions and registries:** `defineCanonicalEntity`, `defineSystem`,
  `defineSystemEntityContract`, `defineMappingTransform`,
  `createContractRegistry`, `ActionOperationRegistry`,
  `ActionOperationContractError`, `ProcessReactionRegistry`,
  `ActionDeliveryDriverRegistry`, `EntityPersistenceRegistry`.
- **Contribution construction:** `registerActionOperationContributions`,
  `registerProcessReactionContributions`,
  `createActionDeliveryDriverRegistry`,
  `createAsyncEntityPersistenceContribution`,
  `defineSyncPersistenceContribution`,
  `emptyAsyncEntityPersistenceContribution`,
  `mergeEntityPersistenceContributions`,
  `runAsyncEntityPersistenceMigrations`.
- **Configuration schemas:** `systemConnectionsSchema`,
  `systemConnectionAvailabilitySchema`,
  `serializableActionOperationContractSchema`,
  `canonicalFieldSchema`, `canonicalEntityDefinitionSchema`,
  `systemDefinitionSchema`, `systemEntityContractSchema`,
  `mappingTransformDefinitionSchema`, `syncRecurrenceSchema`,
  `syncScheduleDefinitionSchema`.
- **Contract constants and utilities:** `canonicalScalarTypes`,
  `normalisationPolicies`, `compareSourceVersions`,
  `parseObservationMetadata`, `sourceVersionFromObservation`,
  `AppClientError`.
- **Sync operator:** `SyncBootstrapOperatorService`. Bootstrap callers submit
  typed status, cases,
  refresh, approve, reject, target-only classification, or activation commands
  through `execute`. Successful outcomes are tagged by command; known failures
  distinguish invalid commands, missing runs, stale revisions and evidence,
  over-age evidence, unresolved review, and invalid phase, while unknown
  failures remain visible. `execute` is the only Bootstrap operator entry point.
  Schedule commands use the public Sync Persistence module directly; schedule
  claim and lease advancement stays private to the Engine.

The package also exports the semantic TypeScript types associated with Engine
Configuration, Host Contribution, definitions, registries, Process Reactions,
Action Delivery, entity persistence, polling, reconciliation, desire
generation, and synchronization. Primitive persistence commands and storage,
transition, and contribution implementation details remain private to the
Engine.

The Engine owns persistence, TAR handling, HTTP hosting, Trigger Processing,
Action Delivery, retries, schedules, cleanup, and Bree worker scheduling.
Fastify and Bree implementation objects remain behind the exported
`FastifyBreeRuntimeHost` adapter. Client Projects provide contributions
through the public package root; callback-bearing contributions use explicit
host module references when serialized into Engine Configuration.

## Persistence migration

The coordinated release intentionally removes the synchronous APP persistence
callback contract. Client migration `apply` and `validate` callbacks, entity
repositories, materializers, and transactions use the asynchronous
`AsyncEntityPersistenceDatabase` / `AsyncEntityPersistenceSession` shape.
Queries use `execute(...)`, and transaction bodies return promises.

Client Projects must replace `prepare`, `get`, `all`, `run`, and synchronous
transaction callbacks, then await every persistence result. Existing SQLite
data and schema migrations remain supported; this is a source-level migration,
not a requirement to replace the APP Database.

## Lifecycle

```ts
const runtimeHost = new FastifyBreeRuntimeHost({
  host: '127.0.0.1',
  port: 3000,
});
const engine = createEngine(configuration, runtimeHost);

await engine.start();
const baseUrl = engine.httpBaseUrl();
await engine.stop();
```

Combined, HTTP-only, and worker-only roles use the same lifecycle. Startup is
atomic: if any selected component fails, already initialized resources are
closed before `start()` rejects. `EngineRuntimeHost` is the framework-neutral
composition contract; `FastifyBreeRuntimeHost` is the standard adapter. Client
Projects do not receive or register Fastify routes or Bree jobs through this
boundary.

## Bootstrap operator

```ts
import {
  requireSyncBootstrapOperatorResult,
  SyncBootstrapOperatorService,
  type SyncBootstrapOperatorCommand,
} from '@niceandjunky/bridgekit-engine';

const command = {
  kind: 'STATUS',
  processName: 'orders-to-fulfillment',
} satisfies SyncBootstrapOperatorCommand;
const operator = new SyncBootstrapOperatorService(persistence.sync);
const status = requireSyncBootstrapOperatorResult(operator.execute(command));
```

`execute` keeps parsing, human-readable formatting, and JSON formatting outside
the Engine. Refresh returns a promise; the other commands return immediately.
Callers consume tagged outcomes directly or use
`requireSyncBootstrapOperatorResult` when an exceptional adapter boundary is
desired.

## Documentation

For full architectural guides, schemas, worker mechanics, and starter templates,
see the [Bridgekit Documentation](https://github.com/niceandjunky/bridgekit).

## License

Apache-2.0. See `LICENSE` and `NOTICE` in the published package.
