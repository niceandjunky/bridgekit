// SPDX-License-Identifier: Apache-2.0
export {
  createEngine,
  type CreateEngineOptions,
} from './engine/engine-runtime.js';
export type { Engine, EngineRuntimeRole } from './engine/engine-runtime.js';
export {
  defineEngineConfiguration,
  validateEngineConfiguration,
} from '@niceandjunky/bridgekit-engine';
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
} from '@niceandjunky/bridgekit-engine';
export {
  ActionOperationContractError,
  ActionOperationRegistry,
} from '@niceandjunky/bridgekit-engine';
export { ProcessReactionRegistry } from '@niceandjunky/bridgekit-engine';
export type {
  AppDatabaseConfiguration,
  EngineConfiguration,
  EngineConfigurationInput,
  EngineRuntimePolicy,
  SerializableIntegrationDefinitionInput,
} from '@niceandjunky/bridgekit-engine';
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
} from '@niceandjunky/bridgekit-engine';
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
} from '@niceandjunky/bridgekit-engine';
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
} from '@niceandjunky/bridgekit-engine';
export type {
  ActionOperation,
  ActionOperationContract,
  SerializableActionOperationContract,
} from '@niceandjunky/bridgekit-engine';
export type {
  BusinessEvent,
  MatchedProcessReaction,
  ProcessReaction,
  ProcessReactionContext,
  ProcessReactionTrigger,
} from '@niceandjunky/bridgekit-engine';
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
} from '@niceandjunky/bridgekit-engine';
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
  ActionDeliveryConnectionType,
  ActionDeliveryDriver,
  ActionDeliveryDriverContribution,
  ActionDeliveryDriverFactory,
  ActionDeliveryDriverFactoryContext,
  DeliveryOutcome,
  DeliveryRequest,
  DeliverySuccess,
  DeliveryFailure,
} from '@niceandjunky/bridgekit-engine';
export type {
  MappingIntent,
  ProcessReactionOutput,
} from '@niceandjunky/bridgekit-engine';
