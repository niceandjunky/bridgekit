/**
 * Bridgekit: Webhook Ingestion & Local Buffering
 * 
 * Main entry point for the application.
 */

export { initializeDatabase } from './db/database.js';
export type { DatabaseConnection } from './db/database.js';
export { ZellisWebhookHandler } from './webhooks/handler.js';
export type { WebhookConfig } from './webhooks/handler.js';
export { mcpCoreClient } from './webhooks/mcp-client.js';
export type { TriggerLogPayload } from './webhooks/mcp-client.js';
