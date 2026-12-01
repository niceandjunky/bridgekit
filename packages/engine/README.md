# `@niceandjunky/bridgekit-engine`

Public Engine Configuration and Host Contribution contracts for Bridgekit
Client Projects.

## Supported import

Import the supported API from the package root:

```ts
import {
  defineEngineConfiguration,
  defineHostContribution,
} from '@niceandjunky/bridgekit-engine';
```

The package does not publish or support deep import paths.

## Public values

- **Configuration:** `defineEngineConfiguration`,
  `validateEngineConfiguration`, `validateEngineConnectionReferences`.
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
  `createEntityPersistenceContribution`,
  `emptyEntityPersistenceContribution`,
  `mergeEntityPersistenceContributions`,
  `runEntityPersistenceMigrations`.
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

The package also exports the TypeScript types associated with Engine
Configuration, Host Contribution, definitions, registries, Process Reactions,
Action Delivery, entity persistence, polling, reconciliation, desire
generation, and synchronization.

Runtime hosting implementations and Client Project composition remain owned by
the Bridgekit host package. Callback-bearing contributions use explicit host
module references when they are serialized into Engine Configuration.

## License

Apache-2.0. See `LICENSE` and `NOTICE` in the published package.
