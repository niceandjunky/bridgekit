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
} from './contracts/sync-persistence.js';
export type {
  PollingRecord,
  PollingSystemRegistration,
  PollingEntityRegistration,
  ReconciliationState,
  PersistedSyncLog,
  ReconciliationMappingUpdate,
  ReconciliationDesiredProjection,
  SyncBootstrapOutcome,
  SyncBootstrapRecordOutcome,
  SyncBootstrapCounts,
  SyncBootstrapReviewDecision,
  SyncBootstrapReviewContext,
  SyncBootstrapPairing,
  ApproveBootstrapMappingInput,
  ClassifyBootstrapTargetOnlyInput,
  ActivateBootstrapReviewInput,
  ActivatedBootstrapReview,
  SyncBootstrapDeliveryStatus,
  SyncBootstrapActivationRecordResult,
  SyncBootstrapActivationResult,
  SyncBootstrapActivationProcess,
  SyncBootstrapActivationRecord,
  SyncBootstrapActivationPlan,
  SyncBootstrapActivationAction,
  TriggerProvenance,
  RecordSyncBootstrapActivationInput,
  SyncBootstrapReport,
  SyncBootstrapRefreshInput,
  SyncBootstrapRefreshProcess,
  StartSyncBootstrapCommand,
  PersistedSyncBootstrapRun,
  PersistedSyncBootstrapSnapshots,
  SyncBootstrapInspectionRun,
  SyncBootstrapActionCounts,
  SyncBootstrapInspectionReviewCounts,
  SyncBootstrapInspectionReviewCase,
  SyncBootstrapInspectionSchedule,
  BeginSyncBootstrapInput,
  BootstrapMappingDecisionResult,
  AcquirePollingInput,
  SyncPersistenceContributionKind,
  SyncPersistenceContributionOutcome,
  SyncPersistenceContributionPlan,
  SyncPersistenceContributionRegistration,
  SyncPersistenceContributionContext,
  SyncPersistenceContributionsFactory,
  SyncPersistenceContributionEffect,
  SyncPersistenceContributionEffectResult,
  SyncPersistenceContributionPlanIterator,
  SyncPersistenceContributionExecution,
  SyncPersistenceContributionDefinition,
  SyncPersistenceContribution,
  SyncPersistenceCommandErrorCode,
  SyncPersistenceBootstrapInspection,
  AcceptSyncBootstrapProposalsInput,
  SyncBootstrapProposalAcceptanceCounts,
  SyncBootstrapProposalAcceptanceResult,
  InspectSyncBootstrapInput,
  RequestManualSyncRunInput,
  AcceptedManualSyncRunRequest,
  RejectedManualSyncRunRequest,
  ManualSyncRunRequest,
  InspectSyncScheduleInput,
  EnableSyncScheduleInput,
  DisableSyncScheduleInput,
  UpdateSyncScheduleRecurrenceInput,
  SyncScheduleInspection,
  SyncPersistenceOccurrenceResult,
  SyncPersistenceContributionCommandResult,
  SyncPersistenceDesireObservationResult,
  SyncPersistencePollingResult,
  SyncProcessContributionEvidence,
  ReconciliationContributionEvidence,
  SyncPersistenceAbsentProjection,
  SyncPersistenceAbsentProjectionsResult,
  SyncPersistenceFinalizedAbsenceResult,
  SyncTriggerDesireEffect,
  CompleteSyncTriggerProcessingInput,
  SyncBootstrapActivationContributionEffects,
  SyncBootstrapActivationContribution,
  SyncBootstrapActivationContributionContext,
  SyncPersistenceContributions,
  SyncPersistenceModule,
  SyncPersistenceConnection,
  SyncPersistenceBootstrapRefreshInspection,
} from './contracts/sync-persistence.js';

export {
  openSyncPersistence,
} from './persistence/app-persistence.js';
export {
  openReadOnlySyncBootstrapInspection,
} from './persistence/app-persistence-compatibility.js';
export type {
  AppPersistenceOptions,
  AsyncAppPersistence,
  AsyncAppPersistenceSession,
  AsyncAppPersistenceSessionFactory,
  AsyncAppPersistenceTransaction,
  AsyncPersistenceModule,
  OpenedSyncPersistence,
  OpenSyncPersistenceOptions,
  SyncObservability,
  SyncPersistenceContributionsProvider,
} from './persistence/app-persistence-contract.js';

export {
  requireSyncBootstrapOperatorResult,
  SyncBootstrapOperatorService,
} from './sync/bootstrap-operator.js';
export type * from './sync/bootstrap-operator.js';

export {
  syncRecurrenceSchema,
  syncScheduleDefinitionSchema,
} from './contracts/sync-schedule.js';
export type * from './contracts/sync-schedule.js';
