// SPDX-License-Identifier: Apache-2.0
/**
 * Bridgekit: Webhook Ingestion & Local Buffering
 * 
 * Main entry point for the application.
 */

export {
  initializeAppPersistence,
  initializeDatabase,
  AppDatabaseClient,
} from './systems/app/composition.js';
export type {
  AppPersistence,
  AppPersistenceOptions,
  DatabaseConnection,
} from './engine/persistence/database.js';
export { bootstrap } from './systems/bootstrap.js';
export {
  defineEngineConfiguration,
  validateEngineConfiguration,
} from './engine/engine-configuration.js';
export {
  createEmployeeBootstrapProcess,
  runEmployeeBootstrap,
} from './systems/app/processes.js';
export type {
  EmployeeBootstrapProcess,
  RunEmployeeBootstrapOptions,
} from './systems/app/processes.js';
export {
  createContractRegistry,
  defineCanonicalEntity,
  defineHostContribution,
  defineIntegrationDefinition,
  defineMappingTransform,
  defineSystem,
  defineSystemEntityContract,
  getEntityPersistenceContribution,
  validateHostDriverContributions,
  validateHostContribution,
} from './engine/contracts/host-contribution.js';
export {
  ActionOperationContractError,
  ActionOperationRegistry,
} from './engine/contracts/action-operation.js';
export {
  ProcessReactionRegistry,
} from './engine/contracts/process-reaction.js';
export type {
  BootstrapContext,
  BootstrapOptions,
  BootstrapWorker,
  ValidatedBootstrapConfig,
} from './systems/bootstrap.js';
export type {
  AppDatabaseConfiguration,
  EngineConfiguration,
  EngineConfigurationInput,
  EngineRuntimePolicy,
  SerializableIntegrationDefinitionInput,
} from './engine/engine-configuration.js';
export type {
  CanonicalEntityDefinition,
  CanonicalFieldDefinition,
  CanonicalRelationshipDefinition,
  CanonicalScalarType,
  ContractRegistry,
  DirectContractField,
  HostContribution,
  HostContributionInput,
  HostDriver,
  HostDriverContribution,
  HostEntityRepository,
  HostEntityRepositoryContribution,
  HostEntityMaterializerContribution,
  HostMigrationContribution,
  HostProcess,
  HostProcessContribution,
  IntegrationDefinition,
  IntegrationDefinitionInput,
  IgnoredContractField,
  ManyToManyMappingTransform,
  ManyToOneMappingTransform,
  MappingDirection,
  MappingTransformDefinition,
  MatchingRole,
  NormalisationPolicy,
  OneToManyMappingTransform,
  OneToOneMappingTransform,
  PersistencePolicy,
  RegistryConfiguration,
  RelationshipCardinality,
  SystemContractField,
  SystemContractRelationship,
  SystemDefinition,
  SystemEntityContract,
  SystemRole,
  TransformCardinality,
  TransformContractField,
} from './engine/contracts/host-contribution.js';
export {
  classifySqliteFailure,
  SqliteDriver,
} from './drivers/sqlite/sqlite-driver.js';
export type {
  SqliteDriverOptions,
  SqliteFailure,
  SqliteOutcome,
  SqliteSuccess,
} from './drivers/sqlite/sqlite-driver.js';
export {
  createEntityPersistenceContribution,
  EntityPersistenceRegistry,
  mergeEntityPersistenceContributions,
  runEntityPersistenceMigrations,
} from './engine/contracts/entity-persistence.js';
export type {
  EntityMaterializationContext,
  EntityMaterializationIntent,
  EntityMaterializationResult,
  EntityMaterializer,
  EntityMigration,
  EntityMigrationInput,
  EntityPersistenceContribution,
  EntityPersistenceContributionInput,
  EntityPersistenceDatabase,
  EntityPersistenceStatement,
  EntityRepository,
  EntityRepositoryContribution,
} from './engine/contracts/entity-persistence.js';
export type {
  ActionOperation,
  ActionOperationContract,
  SerializableActionOperationContract,
} from './engine/contracts/action-operation.js';
export type {
  BusinessEvent,
  MatchedProcessReaction,
  ProcessReaction,
  ProcessReactionContext,
  ProcessReactionTrigger,
} from './engine/contracts/process-reaction.js';

// New decomposed classes (Phase 1)
export { PayloadValidator, ValidationError } from './engine/webhooks/payload-validator.js';
export { DeduplicationEngine, DeduplicationError } from './engine/webhooks/deduplication-engine.js';
export { TARLogger, TriggerLogError } from './engine/webhooks/tar-logger.js';
export { WebhookHandler } from './engine/webhooks/handler.js';
export type { WebhookHandlerConfig, WebhookResult } from './engine/webhooks/handler.js';
export { RequestOrchestrator } from './engine/webhooks/request-orchestrator.js';
export { HealthCheck } from './engine/webhooks/health-check.js';
export type { HealthStatus } from './engine/webhooks/health-check.js';
export { MockAppClient } from './engine/webhooks/app-client.js';
export {
  HttpLearningClient,
  InMemoryLearningClient,
  LearningApiDriver,
} from './drivers/cornerstone/learning-client.js';
export {
  ApiDriver,
  extractApiRetryHint,
  shouldMockApiOutbound,
} from './drivers/api/api-driver.js';
export {
  oauthAuthentication,
  staticBearerAuthentication,
} from './drivers/api/authentication.js';
export {
  nextLinkPagination,
  offsetLimitPagination,
  pageNumberPagination,
} from './drivers/api/pagination.js';
export {
  ActionDeliveryDriverRegistry,
  createActionDeliveryDriverRegistry,
} from './engine/contracts/action-delivery-driver.js';
export type {
  AppClient,
  AppIdentifier,
  AppMappingFixture,
} from './engine/webhooks/app-client.js';
export type {
  ApiDriverOptions,
  ApiRequest,
  ApiResponse,
  ApiRetryHint,
  ApiRetryHintPolicy,
} from './drivers/api/api-driver.js';
export type {
  ApiAuthentication,
  AuthenticationRequest,
  OAuthTokenProvider,
} from './drivers/api/authentication.js';
export type {
  NextLinkPaginationOptions,
  OffsetLimitPaginationOptions,
  PageNumberPaginationOptions,
  PaginationContext,
  PaginationPolicy,
} from './drivers/api/pagination.js';
export type {
  LearningClient,
  LearningDeliveryResponse,
  HttpLearningClientOptions,
} from './drivers/cornerstone/learning-client.js';
export type {
  ActionDeliveryConnectionType,
  ActionDeliveryDriver,
  ActionDeliveryDriverContribution,
  ActionDeliveryDriverFactory,
  ActionDeliveryDriverFactoryContext,
  DeliveryOutcome,
  DeliveryRequest,
  DeliverySuccess,
  DeliveryFailure,
} from './engine/contracts/action-delivery-driver.js';
export type {
  MappingIntent,
  ProcessReactionOutput,
} from './engine/contracts/process-reaction.js';
