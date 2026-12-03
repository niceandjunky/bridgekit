// SPDX-License-Identifier: Apache-2.0
export {
  defineEngineConfiguration,
  validateEngineConfiguration,
  validateEngineConnectionReferences,
} from './engine-configuration.js';
export type * from './engine-configuration.js';

export {
  createEngine,
  Engine,
} from './engine-runtime.js';
export type {
  CreateEngineOptions,
  EngineRuntimeRole,
} from './engine-runtime.js';

export {
  ActionDeliveryDriverRegistry,
  createActionDeliveryDriverRegistry,
  systemConnectionAvailabilitySchema,
  systemConnectionsSchema,
} from './contracts/action-delivery-driver.js';
export type * from './contracts/action-delivery-driver.js';

export {
  ActionOperationContractError,
  ActionOperationRegistry,
  registerActionOperationContributions,
  serializableActionOperationContractSchema,
} from './contracts/action-operation.js';
export type * from './contracts/action-operation.js';

export { AppClientError } from './contracts/app-client.js';
export type * from './contracts/app-client.js';

export {
  defineCanonicalEntity,
  defineMappingTransform,
  defineSystem,
  defineSystemEntityContract,
} from './contracts/contract-factories.js';
export { createContractRegistry } from './contracts/contract-registry.js';
export {
  canonicalEntityDefinitionSchema,
  canonicalFieldSchema,
  mappingTransformDefinitionSchema,
  systemDefinitionSchema,
  systemEntityContractSchema,
} from './contracts/contract-schemas.js';
export {
  canonicalScalarTypes,
  normalisationPolicies,
} from './contracts/contract-types.js';
export type * from './contracts/contract-types.js';

export {
  compareSourceVersions,
  parseObservationMetadata,
  sourceVersionFromObservation,
} from './contracts/desire-generation.js';
export type * from './contracts/desire-generation.js';

export {
  createEntityPersistenceContribution,
  emptyEntityPersistenceContribution,
  EntityPersistenceRegistry,
  mergeEntityPersistenceContributions,
  runEntityPersistenceMigrations,
} from './contracts/entity-persistence.js';
export type * from './contracts/entity-persistence.js';

export {
  defineHostContribution,
  defineIntegrationDefinition,
  getEntityPersistenceContribution,
  validateHostContribution,
  validateHostDriverContributions,
} from './contracts/host-contribution.js';
export type * from './contracts/host-contribution.js';
export type * from './contracts/polling-persistence.js';

export {
  ProcessReactionRegistry,
  registerProcessReactionContributions,
} from './contracts/process-reaction.js';
export type * from './contracts/process-reaction.js';
export type * from './contracts/reconciliation-persistence.js';
export {
  SyncBootstrapInspectionError,
  SyncPersistenceCommandError,
} from './contracts/sync-persistence.js';
export type * from './contracts/sync-persistence.js';

export {
  openReadOnlySyncBootstrapInspection,
  openSyncBootstrapOperatorPersistence,
} from './persistence/database.js';
export type {
  SyncBootstrapOperatorPersistence,
} from './persistence/database.js';

export {
  SyncBootstrapOperatorService,
} from './sync/bootstrap-operator.js';
export type * from './sync/bootstrap-operator.js';

export {
  syncRecurrenceSchema,
  syncScheduleDefinitionSchema,
} from './contracts/sync-schedule.js';
export type * from './contracts/sync-schedule.js';
