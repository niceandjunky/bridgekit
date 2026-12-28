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
  EngineRuntimeHost,
  EngineRuntimeHttpMethod,
  EngineRuntimeJob,
  EngineRuntimeRequest,
  EngineRuntimeResponse,
  EngineRuntimeRoute,
  EngineRuntimeRole,
} from './engine-runtime.js';
export {
  FastifyBreeRuntimeHost,
} from './fastify-bree-runtime-host.js';
export type {
  FastifyBreeRuntimeHostOptions,
} from './fastify-bree-runtime-host.js';
export type {
  DatabaseConnectionPort,
} from './domain/database-connection-port.js';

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
  createAsyncEntityPersistenceContribution,
  emptyAsyncEntityPersistenceContribution,
  EntityPersistenceRegistry,
  mergeEntityPersistenceContributions,
  runAsyncEntityPersistenceMigrations,
  runInAsyncEntityPersistenceTransaction,
} from './contracts/entity-persistence.js';
export type {
  AsyncEntityMigration,
  AsyncEntityMigrationInput,
  AsyncEntityPersistenceContribution,
  AsyncEntityPersistenceDatabase,
  AsyncEntityPersistenceSession,
  AsyncEntityRepository,
  BoundAsyncEntityRepository,
  BoundEntityPersistenceRegistry,
  BoundEntityRepository,
  EntityDeliveryStateInput,
  EntityDeliveryStateRepository,
  EntityMaterializationContext,
  EntityMaterializationIntent,
  EntityMaterializationResult,
  EntityMaterializer,
  EntityMaterializerInput,
  EntityRepositoryContribution,
} from './contracts/entity-persistence.js';

export {
  defineHostContribution,
  defineIntegrationDefinition,
  getEntityPersistenceContribution,
  validateHostContribution,
  validateHostDriverContributions,
} from './contracts/host-contribution.js';
export type * from './contracts/host-contribution.js';

export {
  ProcessReactionRegistry,
  registerProcessReactionContributions,
} from './contracts/process-reaction.js';
export type * from './contracts/process-reaction.js';
export {
  defineSyncPersistenceContribution,
  SyncBootstrapInspectionError,
  SyncPersistenceCommandError,
  SyncPersistenceOperationError,
} from './persistence/index.js';
export type {
  PollingRecord,
  PollingCheckpoint,
  PollingPage,
  PollingDriver,
  NormalizedPollingDiagnostic,
  ReconciliationState,
  PersistedSyncLog,
  SyncBootstrapRecordOutcome,
  ApproveBootstrapMappingInput,
  ClassifyBootstrapTargetOnlyInput,
  ActivateBootstrapReviewInput,
  ActivatedBootstrapReview,
  SyncBootstrapActivationResult,
  SyncBootstrapActivationProcess,
  SyncBootstrapActivationRecord,
  SyncBootstrapActivationPlan,
  SyncBootstrapActivationAction,
  SyncBootstrapReport,
  SyncBootstrapRefreshProcess,
  PersistedSyncBootstrapRun,
  BootstrapMappingDecisionResult,
  SyncPersistenceContributionContext,
  SyncPersistenceContributionEffect,
  SyncPersistenceContributionEffectResult,
  SyncPersistenceContribution,
  SyncPersistenceContributions,
  SyncPersistenceContributionsFactory,
  ManualSyncRunRequest,
  SyncScheduleInspection,
  SyncPersistenceContributionCommandResult,
  SyncPersistenceDesireObservationResult,
  SyncPersistenceAbsentProjectionsResult,
  SyncBootstrapActivationContributionEffects,
  SyncBootstrapActivationContribution,
  SyncPersistenceModule,
  SyncPersistenceConnection,
  AsyncSyncPersistenceModule,
  AsyncSyncPersistenceConnection,
  SynchronousSyncPersistenceOperations,
  AsyncSyncPersistenceOperations,
  RegisterSyncScheduleInput,
  LockSyncRunInput,
  RenewSyncRunLeaseInput,
  RetrySyncRunInput,
  CompleteSyncRunInput,
  FailSyncRunInput,
  SyncRunInspection,
  SyncPersistenceOperation,
} from './persistence/index.js';

export {
  createAppPersistenceFacade,
  openReadOnlySyncBootstrapInspection,
  openSyncPersistence,
} from './persistence/index.js';
export type {
  AppPersistence,
  AppPersistenceFacade,
  AppPersistenceOptions,
  ArchiveAppMappingByExternalIdCommand,
  ArchiveAppMappingCommand,
  AsyncAppPersistence,
  AsyncAppPersistenceSession,
  AsyncAppPersistenceSessionFactory,
  AsyncAppPersistenceTransaction,
  AsyncPersistenceModule,
  OpenedSyncPersistence,
  OpenSyncPersistenceOptions,
  PersistDeliveryStateCommand,
  RecordDeliveredProjectionCommand,
  ReplaceAppMappingCommand,
  ResolveCanonicalIdentityCommand,
  ResolveTargetMappingCommand,
  SyncObservability,
  SyncPersistenceContributionsProvider,
} from './persistence/index.js';

export {
  createLocalSyncBootstrapOperatorPersistenceGateway,
  requireSyncBootstrapOperatorResult,
  SyncBootstrapOperatorService,
} from './sync/bootstrap-operator.js';
export type * from './sync/bootstrap-operator.js';

export {
  syncRecurrenceSchema,
  syncScheduleDefinitionSchema,
} from './contracts/sync-schedule.js';
export type * from './contracts/sync-schedule.js';
