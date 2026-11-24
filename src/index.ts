/**
 * Bridgekit: Webhook Ingestion & Local Buffering
 * 
 * Main entry point for the application.
 */

export { initializeDatabase } from './db/database.js';
export type { DatabaseConnection } from './db/database.js';
export { bootstrap } from './systems/bootstrap.js';
export type {
  BootstrapContext,
  BootstrapOptions,
  BootstrapWorker,
  ValidatedBootstrapConfig,
} from './systems/bootstrap.js';

// New decomposed classes (Phase 1)
export { PayloadValidator, ValidationError } from './webhooks/payload-validator.js';
export { DeduplicationEngine, DeduplicationError } from './webhooks/deduplication-engine.js';
export { TARLogger, TriggerLogError } from './webhooks/tar-logger.js';
export { WebhookHandler } from './webhooks/handler-new.js';
export type { WebhookHandlerConfig, WebhookResult } from './webhooks/handler-new.js';
export { RequestOrchestrator } from './webhooks/request-orchestrator.js';
export { HealthCheck } from './webhooks/health-check.js';
export type { HealthStatus } from './webhooks/health-check.js';
export { AppDatabaseClient, MockAppClient } from './webhooks/app-client.js';
export {
  HttpLearningClient,
  InMemoryLearningClient,
} from './targets/learning-client.js';
export type {
  AppClient,
  AppIdentifier,
  AppMappingFixture,
} from './webhooks/app-client.js';
export type {
  LearningClient,
  LearningDeliveryResponse,
  HttpLearningClientOptions,
} from './targets/learning-client.js';
export type {
  WebhookAdapter,
  WebhookAdapterContext,
} from './adapters/registry.js';

export { mcpCoreClient } from './webhooks/mcp-client.js';
export type { TriggerLogPayload } from './webhooks/mcp-client.js';
