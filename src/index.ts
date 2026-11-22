/**
 * Bridgekit: Webhook Ingestion & Local Buffering
 * 
 * Main entry point for the application.
 */

export { initializeDatabase } from './db/database.js';
export type { DatabaseConnection } from './db/database.js';
export { WebhookHandler } from './webhooks/handler.js';
export type { WebhookHandlerConfig } from './webhooks/handler.js';
export { mcpCoreClient } from './webhooks/mcp-client.js';
export type { TriggerLogPayload } from './webhooks/mcp-client.js';
