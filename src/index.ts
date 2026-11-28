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
} from './db/database.js';
export { bootstrap } from './systems/bootstrap.js';
export {
  defineHostContribution,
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
} from './engine/contracts/host-contribution.js';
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
export { PayloadValidator, ValidationError } from './webhooks/payload-validator.js';
export { DeduplicationEngine, DeduplicationError } from './webhooks/deduplication-engine.js';
export { TARLogger, TriggerLogError } from './webhooks/tar-logger.js';
export { WebhookHandler } from './webhooks/handler.js';
export type { WebhookHandlerConfig, WebhookResult } from './webhooks/handler.js';
export { RequestOrchestrator } from './webhooks/request-orchestrator.js';
export { HealthCheck } from './webhooks/health-check.js';
export type { HealthStatus } from './webhooks/health-check.js';
export { MockAppClient } from './webhooks/app-client.js';
export {
  HttpLearningClient,
  InMemoryLearningClient,
  LearningApiDriver,
} from './targets/learning-client.js';
export { ApiDriver, extractApiRetryHint } from './drivers/api/api-driver.js';
export {
  bearerAuthentication,
  oauthAuthentication,
  oauthTokenAuthentication,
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
} from './targets/action-delivery-driver.js';
export type {
  AppClient,
  AppIdentifier,
  AppMappingFixture,
} from './webhooks/app-client.js';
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
} from './targets/learning-client.js';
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
} from './targets/action-delivery-driver.js';
export type {
  WebhookAdapter,
  WebhookAdapterContext,
} from './adapters/registry.js';
