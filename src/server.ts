import Fastify from 'fastify';
import { FastifyRequest, FastifyReply } from 'fastify';
import Bree from 'bree';
import path from 'path';
import { fileURLToPath } from 'url';
import { config } from './env.js';
import { initializeDatabase } from './db/database.js';
import { PayloadValidator } from './webhooks/payload-validator.js';
import { DeduplicationEngine } from './webhooks/deduplication-engine.js';
import { TARLogger } from './webhooks/tar-logger.js';
import { WebhookHandler } from './webhooks/handler-new.js';
import { RequestOrchestrator } from './webhooks/request-orchestrator.js';
import { HealthCheck } from './webhooks/health-check.js';
import { registerActionStatusRoute } from './actions/status-route.js';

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

    // 3. & 4. & 5. Initialize webhook handler with decomposed classes
    console.log('[bootstrap] Creating Fastify server...');
    console.log('[bootstrap] Initializing webhook handler components...');
    
    // Create Fastify instance
    const fastify = Fastify();
    
    // Instantiate dependencies
    const validator = new PayloadValidator();
    const deduplicationEngine = new DeduplicationEngine();
    const tarLogger = new TARLogger();
    const webhookHandler = new WebhookHandler(db, {
      webhookSecrets: config.webhookSecrets,
      hmacVerify: config.hmacVerify === 'true',
    }, validator, deduplicationEngine, tarLogger);
    const orchestrator = new RequestOrchestrator(webhookHandler);
    const healthCheck = new HealthCheck(db);

    // Register /health endpoint
    fastify.get('/health', async (_request: FastifyRequest, reply: FastifyReply) => {
      const status = healthCheck.check();
      const statusCode = status.status === 'healthy' ? 200 : 503;
      return reply.status(statusCode).send(status);
    });

    // Register webhook handler route
    fastify.post(
      '/webhooks/:system/:event',
      { bodyLimit: 1048576 },
      (req: FastifyRequest, reply: FastifyReply) =>
        orchestrator.handleWebhookRequest(req, reply)
    );
    registerActionStatusRoute(fastify, db, config.actionOverrideToken);

    // Log registered routes
    const routesList = ['/health', '/webhooks/{system}/{event}', '/actions/{id}/status'];
    console.log(`[bootstrap] Routes registered: ${routesList.join(', ')}`);

    // 5b. Initialize Bree worker scheduler for shipping and cleanup
    console.log('[bootstrap] Initializing Bree worker scheduler...');
    const jobs = [
      {
        name: 'cleanup-worker',
        path: path.join(__dirname, 'workers/cleanup-worker.ts'),
        interval: config.cleanupIntervalMs,
      },
    ];

    // Only add shipping worker if shipping is enabled
    if (config.shippingDriver === 'mcp_rpc') {
      jobs.unshift({
        name: 'shipping-worker',
        path: path.join(__dirname, 'workers/shipping-worker.ts'),
        interval: config.shippingIntervalMs,
      });
    }

    bree = new Bree({
      root: path.join(__dirname, 'workers'),
      jobs,
    });

    await bree.start();
    console.log(`[bootstrap] Bree worker scheduler started`);
    if (config.shippingDriver === 'mcp_rpc') {
      console.log(`[bootstrap]   - shipping-worker: ${config.shippingIntervalMs}ms interval`);
    } else {
      console.log(`[bootstrap]   - shipping-worker: disabled (SHIPPING_DRIVER=none)`);
    }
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
        await fastify.close();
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
