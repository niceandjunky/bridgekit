/**
 * Bridgekit Server
 *
 * Application bootstrap entry point.
 * Responsibilities:
 * - Validate environment configuration
 * - Initialize the SQLite database
 * - Create and configure Fastify server
 * - Register /health endpoint
 * - Register webhook routes
 * - Initialize Bree worker scheduler
 * - Start listening on configured PORT
 * - Implement graceful shutdown on SIGTERM/SIGINT
 */

import { FastifyRequest, FastifyReply } from 'fastify';
import Bree from 'bree';
import path from 'path';
import { fileURLToPath } from 'url';
import { config } from './env.js';
import { initializeDatabase } from './db/database.js';
import { ZellisWebhookHandler } from './webhooks/handler.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/**
 * Main server initialization function
 */
export async function main(): Promise<void> {
  let bree: Bree | null = null;

  try {
    // 1. Environment config is already validated in env.ts via import
    console.log('[bootstrap] Environment configuration validated');

    // 2. Initialize database
    console.log('[bootstrap] Initializing database...');
    const db = initializeDatabase();
    console.log('[bootstrap] Database ready: .data/core-fallback.db');

    // 3. & 4. & 5. Initialize ZellisWebhookHandler with environment config
    // This creates the Fastify instance and registers webhook routes
    console.log('[bootstrap] Creating Fastify server...');
    console.log('[bootstrap] Initializing webhook handler...');
    const webhookHandler = new ZellisWebhookHandler(db, {
      zellisSecurity: {
        webhookSecret: config.zellisWebhookSecret || '',
      },
      hmacVerify: config.hmacVerify === 'true',
    });

    // Get the Fastify instance from handler
    const fastify = webhookHandler.getFastifyInstance();

    // Register /health endpoint on the same instance
    fastify.get('/health', async (_request: FastifyRequest, reply: FastifyReply) => {
      return reply.status(200).send({ status: 'ok' });
    });

    // Log registered routes
    const eventTypes = [
      'hr-new-employee-joins',
      'hr-employee-updated',
      'hr-employee-post-changed',
      'hr-employee-left',
      'hr-rehired',
    ];
    const routesList = ['/health', ...eventTypes.map(t => `/webhooks/${t}`)];
    console.log(`[bootstrap] Routes registered: ${routesList.join(', ')}`);

    // 5b. Initialize Bree worker scheduler for shipping and cleanup
    console.log('[bootstrap] Initializing Bree worker scheduler...');
    bree = new Bree({
      jobs: [
        {
          name: 'shipping-worker',
          path: path.join(__dirname, 'workers/shipping-worker.js'),
          interval: config.shippingIntervalMs,
        },
        {
          name: 'cleanup-worker',
          path: path.join(__dirname, 'workers/cleanup-worker.js'),
          interval: config.cleanupIntervalMs,
        },
      ],
    });

    await bree.start();
    console.log(`[bootstrap] Bree worker scheduler started`);
    console.log(`[bootstrap]   - shipping-worker: ${config.shippingIntervalMs}ms interval`);
    console.log(`[bootstrap]   - cleanup-worker: ${config.cleanupIntervalMs}ms interval`);

    // 6. Start server on configured PORT
    console.log(`[bootstrap] Starting Fastify server on http://0.0.0.0:${config.port}...`);
    await fastify.listen({ port: config.port, host: '0.0.0.0' });
    console.log(`[bootstrap] Fastify server listening on http://0.0.0.0:${config.port}`);

    // 7. Graceful shutdown handlers
    const gracefulShutdown = async (signal: string): Promise<void> => {
      console.log(`\n[bootstrap] Received ${signal}, shutting down gracefully...`);
      try {
        if (bree) {
          await bree.stop();
        }
        await webhookHandler.stop();
        db.close();
        console.log('[bootstrap] Server and database closed cleanly');
        process.exit(0);
      } catch (error) {
        console.error('[bootstrap] Error during shutdown:', error);
        process.exit(1);
      }
    };

    process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
    process.on('SIGINT', () => gracefulShutdown('SIGINT'));
  } catch (error) {
    console.error('[bootstrap] Fatal error during initialization:', error);
    if (bree) {
      try {
        await bree.stop();
      } catch (stopError) {
        console.error('[bootstrap] Error stopping Bree:', stopError);
      }
    }
    process.exit(1);
  }
}

// Run the server
main().catch((error) => {
  console.error('[bootstrap] Unhandled error:', error);
  process.exit(1);
});
