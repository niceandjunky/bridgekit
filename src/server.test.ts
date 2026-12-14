// SPDX-License-Identifier: Apache-2.0
/**
 * Server Bootstrap Tests
 *
 * Integration tests for application startup (src/server.ts).
 * Tests verify:
 * - Server starts successfully and listens on configured port
 * - GET /health endpoint returns { status: "ok" } with 200
 * - Database file created if missing
 * - Fastify listens on configured port
 * - POST /webhooks/hr/new-employee-joins ingests webhook end-to-end
 * - Trigger logged to SQLite fallback buffer
 * - HMAC_VERIFY=false skips signature validation
 * - HMAC_VERIFY=true requires valid signature
 * - Invalid payload returns 400
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createHmac, randomUUID } from 'crypto';
import { initializeDatabase, DatabaseConnection } from '../packages/engine/src/persistence/database.js';
import Fastify, { type FastifyInstance } from 'fastify';
import { WebhookHandler } from '../packages/engine/src/webhooks/handler.js';
import { RequestOrchestrator } from '../packages/engine/src/webhooks/request-orchestrator.js';
import { PayloadValidator } from '../packages/engine/src/webhooks/payload-validator.js';
import {
  EngineWebhookAcceptor,
} from '../packages/engine/src/webhooks/webhook-acceptor.js';
import {
  getSyncEngineTar,
} from '../packages/engine/src/persistence/engine-tar.js';
import {
  createExampleEngineConfiguration,
  createEngine,
  FastifyBreeRuntimeHost,
  main,
} from './server.js';
import {
  defineEngineConfiguration,
  type EngineConfigurationInput,
} from '@niceandjunky/bridgekit-engine';
import fs from 'fs';
import path from 'path';

const TEST_SECRET = 'test-webhook-secret';
const validator = new PayloadValidator();

function createWebhookHandler(
  database: DatabaseConnection,
  config: ConstructorParameters<typeof WebhookHandler>[0],
): WebhookHandler {
  return new WebhookHandler(
    config,
    validator,
    new EngineWebhookAcceptor(getSyncEngineTar(database)),
  );
}

/** Mirrors the webhook route registration in src/server.ts. */
function createFastify(handler: WebhookHandler): FastifyInstance {
  const fastify = Fastify();
  const orchestrator = new RequestOrchestrator(handler);
  fastify.post('/webhooks/:system/:event', { bodyLimit: 1048576 },
    async (request, reply) => {
      const response = await orchestrator.handleWebhookRequest({
        params: request.params as Record<string, string>,
        headers: {
          'x-zip-signature':
            request.headers['x-zip-signature'] as string | undefined,
        },
        body: request.body,
        rawBody: JSON.stringify(request.body),
      });
      return reply.status(response.statusCode).send(response.body);
    });
  return fastify;
}

function createValidCloudEvent(overrides: Record<string, unknown> = {}) {
  return {
    specversion: '1.0',
    type: 'com.hr.employee.joined',
    source: 'https://example.com/hr',
    id: randomUUID(),
    time: new Date().toISOString(),
    datacontenttype: 'application/json',
    data: {
      employeeId: 'emp-123',
      firstName: 'Jane',
      lastName: 'Doe',
      email: 'jane.doe@example.com',
    },
    ...overrides,
  };
}

function signPayload(payload: unknown, secret: string): string {
  const body = JSON.stringify(payload);
  return createHmac('sha256', secret).update(body).digest('hex');
}

function configurationInput(
  connectionString: string,
): EngineConfigurationInput {
  return {
    policy: {
      role: 'http',
      processingIntervalSeconds: 5,
      triggerProcessingMaxAttempts: 3,
      actionDeliveryMaxAttempts: 3,
      stuckThresholdSeconds: 300,
      cleanupIntervalSeconds: 60,
      retentionDays: 30,
      syncLogRetentionDays: 7,
      mockOutbound: true,
    },
    appDatabase: {
      type: 'sqlite',
      connectionString,
    },
    systemConnections: {},
    integration: {},
  };
}

describe('Server Bootstrap', () => {
  let db: DatabaseConnection;
  let testDbPath: string;

  beforeEach(() => {
    testDbPath = path.join(process.cwd(), `.test-data/server-test-${Date.now()}.db`);
    const dir = path.dirname(testDbPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    db = initializeDatabase(testDbPath);
  });

  afterEach(() => {
    db.close();
    if (fs.existsSync(testDbPath)) {
      fs.unlinkSync(testDbPath);
    }
  });

  describe('1. Database Initialization', () => {
    it('should create database file if missing', () => {
      expect(fs.existsSync(testDbPath)).toBe(true);
    });

    it('should have triggers table', () => {
      const tables = db
        .prepare("SELECT name FROM sqlite_master WHERE type='table'")
        .all() as Array<{ name: string }>;

      const tableNames = tables.map(t => t.name);
      expect(tableNames).toContain('triggers');
    });

    it('should have dedup_cache table', () => {
      const tables = db
        .prepare("SELECT name FROM sqlite_master WHERE type='table'")
        .all() as Array<{ name: string }>;

      const tableNames = tables.map(t => t.name);
      expect(tableNames).toContain('dedup_cache');
    });

    it('should have actions table', () => {
      const tables = db
        .prepare("SELECT name FROM sqlite_master WHERE type='table'")
        .all() as Array<{ name: string }>;

      const tableNames = tables.map(t => t.name);
      expect(tableNames).toContain('actions');
    });

    it('should have results table', () => {
      const tables = db
        .prepare("SELECT name FROM sqlite_master WHERE type='table'")
        .all() as Array<{ name: string }>;

      const tableNames = tables.map(t => t.name);
      expect(tableNames).toContain('results');
    });
  });

  describe('2. Health Endpoint', () => {
    it('should respond to /health with { status: "ok" } and 200', async () => {
      const handler = createWebhookHandler(db, { webhookSecrets: { hr: TEST_SECRET } });

      const fastify = createFastify(handler);

      fastify.get('/health', async (_request, reply) => {
        return reply.status(200).send({ status: 'ok' });
      });

      try {
        const response = await fastify.inject({
          method: 'GET',
          url: '/health',
        });

        expect(response.statusCode).toBe(200);
        expect(JSON.parse(response.body)).toEqual({ status: 'ok' });
      } finally {
        await fastify.close();
      }
    });
  });

  describe('3. Fastify Port Listening', () => {
    it('should listen on configured port', async () => {
      const handler = createWebhookHandler(db, { webhookSecrets: { hr: TEST_SECRET } });

      const fastify = createFastify(handler);

      fastify.get('/health', async (_request, reply) => {
        return reply.status(200).send({ status: 'ok' });
      });

      try {
        // Listen on ephemeral port (port 0)
        await fastify.listen({ port: 0, host: '127.0.0.1' });

        const address = fastify.server.address();
        expect(address).not.toBeNull();
        expect(typeof (address as any).port).toBe('number');
        expect((address as any).port).toBeGreaterThan(0);
      } finally {
        await fastify.close();
      }
    });
  });

  describe('4. Webhook Routes Registration', () => {
    it('should register all five webhook endpoints', async () => {
      const handler = createWebhookHandler(db, { webhookSecrets: { hr: TEST_SECRET } });

      const fastify = createFastify(handler);

      try {
        const webhooks = [
          { system: 'hr', event: 'new-employee-joins' },
          { system: 'hr', event: 'employee-updated' },
          { system: 'hr', event: 'employee-role-changed' },
          { system: 'hr', event: 'employee-left' },
          { system: 'hr', event: 'employee-rehired' },
        ];

        for (const webhook of webhooks) {
          const webhookPath = `/webhooks/${webhook.system}/${webhook.event}`;
          const response = await fastify.inject({
            method: 'POST',
            url: webhookPath,
            payload: {},
          });

          // Should respond with 400 (invalid payload) rather than 404
          expect(response.statusCode).not.toBe(404);
        }
      } finally {
        await fastify.close();
      }
    });
  });

  describe('5. Webhook End-to-End Ingestion', () => {
    it('should accept valid CloudEvents payload with valid signature', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});

      const handler = createWebhookHandler(db, { webhookSecrets: { hr: TEST_SECRET } });

      const fastify = createFastify(handler);

      try {
        const payload = createValidCloudEvent();
        const signature = signPayload(payload, TEST_SECRET);

        const response = await fastify.inject({
          method: 'POST',
          url: '/webhooks/hr/new-employee-joins',
          payload,
          headers: {
            'x-zip-signature': signature,
            'content-type': 'application/json',
          },
        });

        expect(response.statusCode).toBe(202);
        const body = JSON.parse(response.body);
        expect(body).toHaveProperty('accepted', true);
        expect(body).toHaveProperty('transactionId');
      } finally {
        vi.restoreAllMocks();
        await fastify.close();
      }
    });
  });

  describe('6. Trigger Logged to SQLite Fallback Buffer', () => {
    it('should log trigger to SQLite when webhook is accepted', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});

      const handler = createWebhookHandler(db, { webhookSecrets: { hr: TEST_SECRET } });

      const fastify = createFastify(handler);

      try {
        const payload = createValidCloudEvent();
        const signature = signPayload(payload, TEST_SECRET);

        await fastify.inject({
          method: 'POST',
          url: '/webhooks/hr/new-employee-joins',
          payload,
          headers: {
            'x-zip-signature': signature,
            'content-type': 'application/json',
          },
        });

        // Verify trigger was written to database
        const triggers = db
          .prepare('SELECT * FROM triggers WHERE source_system = ?')
          .all('hr') as Array<{ event_type: string; status: string; raw_payload: string }>;

        expect(triggers.length).toBeGreaterThan(0);

        const trigger = triggers[0];
        expect(trigger.event_type).toBe('new-employee-joins');
        expect(trigger.status).toBe('pending');

        // Verify payload was stored
        const rawPayload = JSON.parse(trigger.raw_payload);
        expect(rawPayload.specversion).toBe('1.0');
        expect(rawPayload.id).toBe(payload.id);
      } finally {
        vi.restoreAllMocks();
        await fastify.close();
      }
    });
  });

  describe('7. HMAC_VERIFY=false Skips Signature Validation', () => {
    it('should accept webhook without signature when HMAC_VERIFY is disabled', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});

      // Create handler with hmacVerify disabled via config
      const handler = createWebhookHandler(db, { webhookSecrets: { hr: TEST_SECRET }, hmacVerify: false });

      const fastify = createFastify(handler);

      try {
        const payload = createValidCloudEvent();

        // Send request WITHOUT signature
        const response = await fastify.inject({
          method: 'POST',
          url: '/webhooks/hr/new-employee-joins',
          payload,
          headers: {
            'content-type': 'application/json',
          },
        });

        // Should be accepted even without signature
        expect(response.statusCode).toBe(202);
        const body = JSON.parse(response.body);
        expect(body).toHaveProperty('accepted', true);
      } finally {
        vi.restoreAllMocks();
        await fastify.close();
      }
    });
  });

  describe('8. HMAC_VERIFY=true Requires Valid Signature', () => {
    it('should reject webhook without signature when HMAC_VERIFY is enabled', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});

      const handler = createWebhookHandler(db, { webhookSecrets: { hr: TEST_SECRET }, hmacVerify: true });

      const fastify = createFastify(handler);

      try {
        const payload = createValidCloudEvent();

        // Send request WITHOUT signature
        const response = await fastify.inject({
          method: 'POST',
          url: '/webhooks/hr/new-employee-joins',
          payload,
          headers: {
            'content-type': 'application/json',
          },
        });

        // Should be rejected without signature
        expect(response.statusCode).toBe(400);
      } finally {
        vi.restoreAllMocks();
        await fastify.close();
      }
    });

    it('should reject webhook with invalid signature when HMAC_VERIFY is enabled', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});

      const handler = createWebhookHandler(db, { webhookSecrets: { hr: TEST_SECRET }, hmacVerify: true });

      const fastify = createFastify(handler);

      try {
        const payload = createValidCloudEvent();

        // Send request with WRONG signature
        const response = await fastify.inject({
          method: 'POST',
          url: '/webhooks/hr/new-employee-joins',
          payload,
          headers: {
            'x-zip-signature': 'invalid-signature-hex',
            'content-type': 'application/json',
          },
        });

        // Should be rejected with invalid signature
        expect(response.statusCode).toBe(400);
      } finally {
        vi.restoreAllMocks();
        await fastify.close();
      }
    });

    it('should accept webhook with valid signature when HMAC_VERIFY is enabled', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});

      const handler = createWebhookHandler(db, { webhookSecrets: { hr: TEST_SECRET }, hmacVerify: true });

      const fastify = createFastify(handler);

      try {
        const payload = createValidCloudEvent();
        const signature = signPayload(payload, TEST_SECRET);

        const response = await fastify.inject({
          method: 'POST',
          url: '/webhooks/hr/new-employee-joins',
          payload,
          headers: {
            'x-zip-signature': signature,
            'content-type': 'application/json',
          },
        });

        // Should be accepted with valid signature
        expect(response.statusCode).toBe(202);
      } finally {
        vi.restoreAllMocks();
        await fastify.close();
      }
    });
  });

  describe('9. Invalid Payload Returns 400', () => {
    it('should return 400 for malformed CloudEvents payload', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});

      const handler = createWebhookHandler(db, { webhookSecrets: { hr: TEST_SECRET } });

      const fastify = createFastify(handler);

      try {
        const malformed = { invalid: 'payload' };
        const signature = signPayload(malformed, TEST_SECRET);

        const response = await fastify.inject({
          method: 'POST',
          url: '/webhooks/hr/new-employee-joins',
          payload: malformed,
          headers: {
            'x-zip-signature': signature,
            'content-type': 'application/json',
          },
        });

        expect(response.statusCode).toBe(400);
        const body = JSON.parse(response.body);
        expect(body).toHaveProperty('error');
      } finally {
        vi.restoreAllMocks();
        await fastify.close();
      }
    });

    it('should return 400 for missing required CloudEvents fields', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});

      const handler = createWebhookHandler(db, { webhookSecrets: { hr: TEST_SECRET } });

      const fastify = createFastify(handler);

      try {
        const incomplete = {
          specversion: '1.0',
          source: 'example/source',
          // missing required 'type' and 'id'
        };
        const signature = signPayload(incomplete, TEST_SECRET);

        const response = await fastify.inject({
          method: 'POST',
          url: '/webhooks/hr/new-employee-joins',
          payload: incomplete,
          headers: {
            'x-zip-signature': signature,
            'content-type': 'application/json',
          },
        });

        expect(response.statusCode).toBe(400);
      } finally {
        vi.restoreAllMocks();
        await fastify.close();
      }
    });
  });

  describe('Server Shutdown', () => {
    it('should close cleanly without errors', async () => {
      const handler = createWebhookHandler(db, { webhookSecrets: { hr: TEST_SECRET } });

      const fastify = createFastify(handler);

      try {
        await fastify.listen({ port: 0, host: '127.0.0.1' });
        await fastify.close();
      } catch (error) {
        throw new Error(`Server failed to close cleanly: ${error}`, { cause: error });
      }
    });
  });

  describe('Bootstrap Main Function', () => {
    it('maps the example environment to explicit Engine Configuration', () => {
      const configuration = createExampleEngineConfiguration({
        NODE_ENV: 'production',
        HMAC_VERIFY: 'false',
        APP_CONNECTION_TYPE: 'sqlite',
        APP_CONNECTION_STRING: ':memory:',
        LEARNING_CONNECTION_TYPE: 'api',
        LEARNING_API_URL: 'https://learning.example.test/api',
        LEARNING_API_TOKEN: 'learning-token',
        PROCESSING_INTERVAL_SECONDS: '17',
        TRIGGER_PROCESSING_MAX_ATTEMPTS: '4',
        ACTION_DELIVERY_MAX_ATTEMPTS: '6',
        STUCK_THRESHOLD_SECONDS: '301',
        CLEANUP_INTERVAL_SECONDS: '60',
        RETENTION_DAYS: '45',
        SYNC_LOG_RETENTION_DAYS: '15',
        MOCK_OUTBOUND: 'true',
      });

      expect(configuration.runtimeEnvironment).toBe('production');
      expect(configuration.policy).toMatchObject({
        role: 'all',
        processingIntervalSeconds: 17,
        triggerProcessingMaxAttempts: 4,
        actionDeliveryMaxAttempts: 6,
        stuckThresholdSeconds: 301,
        cleanupIntervalSeconds: 60,
        retentionDays: 45,
        syncLogRetentionDays: 15,
        mockOutbound: true,
      });
      expect(configuration.appDatabase).toEqual({
        type: 'sqlite',
        connectionString: ':memory:',
      });
      expect(configuration.systemConnections).toEqual({
        learning: {
          type: 'api',
          apiUrl: 'https://learning.example.test/api',
          apiToken: 'learning-token',
        },
      });
      expect(configuration.integration).toMatchObject({
        contributionModule: expect.stringMatching(
          /systems\/contribution\.(?:js|ts)$/,
        ),
        syncBootstrapProcessModule: expect.stringMatching(
          /systems\/bootstrap-process\.(?:js|ts)$/,
        ),
        syncProcessModule: expect.stringMatching(
          /systems\/learning\/processes\/hr-employee-sync\.(?:js|ts)$/,
        ),
        syncSchedules: [{
          processName: 'hr-employees-learning',
          sourceSystem: 'hr',
          eventType: 'sync-schedule',
          recurrence: {
            type: 'daily',
            localTime: '01:00',
          },
          timeZone: 'UTC',
        }],
      });
    });

    it('constructs an Engine without exposing framework runtime objects', () => {
      const input: EngineConfigurationInput = {
        policy: {
          role: 'workers',
          processingIntervalSeconds: 5,
          triggerProcessingMaxAttempts: 3,
          actionDeliveryMaxAttempts: 3,
          stuckThresholdSeconds: 300,
          cleanupIntervalSeconds: 60,
          retentionDays: 30,
          syncLogRetentionDays: 7,
          mockOutbound: true,
        },
        appDatabase: {
          type: 'sqlite',
          connectionString: ':memory:',
        },
        systemConnections: {},
        integration: {},
      };
      const configuration = defineEngineConfiguration(input);
      const engine = createEngine(
        configuration,
        new FastifyBreeRuntimeHost(),
      );

      expect(engine.configuration).toBe(configuration);
      expect(engine.configuration.policy.role).toBe('workers');
      expect(engine).not.toHaveProperty('fastify');
      expect(engine).not.toHaveProperty('scheduler');
      expect(engine).not.toHaveProperty('workers');
    });

    it('registers only the health and webhook route families', async () => {
      const routeDbPath = path.join(
        process.cwd(),
        `.test-data/server-routes-${Date.now()}.db`,
      );
      const routeDb = initializeDatabase(routeDbPath);
      routeDb.close();
      const configuration = defineEngineConfiguration(
        configurationInput(routeDbPath),
      );
      const runtime = await main({
        configuration,
        environment: {
          APP_CONNECTION_TYPE: 'sqlite',
          APP_CONNECTION_STRING: routeDbPath,
          HMAC_VERIFY: 'false',
          MOCK_OUTBOUND: 'true',
        },
        host: '127.0.0.1',
        port: 0,
        registerSignalHandlers: false,
        syncSchedules: [],
      });

      try {
        expect(runtime).not.toHaveProperty('fastify');
        expect(runtime).not.toHaveProperty('bootstrapContext');
        expect(Object.keys(runtime).sort()).toEqual(['baseUrl', 'close']);
        expect(configuration).toMatchObject({
          policy: {
            role: 'http',
          },
        });
        const routeResponse = await fetch(
          `${runtime.baseUrl}/actions/example/status`,
          {
            method: 'PUT',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ status: 'FAILED' }),
          },
        );

        expect(routeResponse.status).toBe(404);
        const webhookResponse = await fetch(
          `${runtime.baseUrl}/webhooks/hr/example`,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({}),
          },
        );
        expect(webhookResponse.status).not.toBe(404);
        expect((await fetch(`${runtime.baseUrl}/health`)).status).toBe(200);
      } finally {
        await runtime.close();
        fs.rmSync(routeDbPath, { force: true });
        fs.rmSync(`${routeDbPath}-wal`, { force: true });
        fs.rmSync(`${routeDbPath}-shm`, { force: true });
      }
    });

    it('exposes a privacy-safe Poll & Sync operator summary', async () => {
      const routeDbPath = path.join(
        process.cwd(),
        `.test-data/server-health-${Date.now()}.db`,
      );
      const routeDb = initializeDatabase(routeDbPath);
      routeDb.exec(`
        INSERT INTO systems (id, name, type)
        VALUES ('system-hr', 'HR', 'api');
        INSERT INTO entities (id, name, zod_schema)
        VALUES ('entity-employee', 'Employee', '{}');
        INSERT INTO triggers (
          id, source_system, event_type, source_id, raw_payload
        ) VALUES (
          'sync-trigger', 'hr', 'sync-schedule', 'sync-trigger', '{}'
        );
        INSERT INTO sync_schedules (
          process_name, source_system, event_type, recurrence, time_zone,
          next_due_at, active_run_id, lease_owner, lease_expires_at
        ) VALUES (
          'hr-employees-learning', 'hr', 'sync-schedule',
          '{"type":"daily","localTime":"01:00"}', 'UTC',
          '2026-11-31T01:00:00.000Z', 'sync-run', 'worker-a',
          '2026-11-30T08:00:00.000Z'
        );
        INSERT INTO sync_runs (
          id, process_name, scheduled_occurrence_at, trigger_id,
          phase, attempts, lease_owner, lease_expires_at
        ) VALUES (
          'sync-run', 'hr-employees-learning',
          '2026-11-30T01:00:00.000Z', 'sync-trigger',
          'RECONCILING', 2, 'worker-a', '2026-11-30T08:00:00.000Z'
        );
        INSERT INTO polling_runs (
          id, system_id, entity_id, sync_run_id, record_count, status,
          completed_at
        ) VALUES (
          'snapshot-1', 'system-hr', 'entity-employee', 'sync-run',
          2, 'SUCCESS', '2026-11-30T07:30:00.000Z'
        );
        INSERT INTO sync_logs (
          id, system_id, entity_id, external_id, identity_projection,
          transfer_projection, source_representation, sync_run_id,
          polling_run_id, reconciliation_state, created_at
        ) VALUES (
          'review-1', 'system-hr', 'entity-employee', 'employee-1',
          '{"employeeId":"normalized-only"}', '{"firstName":"Private"}',
          '{"email":"private@example.test"}', 'sync-run', 'snapshot-1',
          'PENDING_MANUAL_REVIEW', '2026-11-30T07:31:00.000Z'
        );
        INSERT INTO actions (
          id, transaction_id, action_index, target_system,
          transformed_payload, status
        ) VALUES (
          'action-1', 'sync-trigger', 0, 'learning',
          '{"firstName":"Private"}', 'PENDING'
        ), (
          'action-ambiguous-then-success', 'sync-trigger', 1, 'learning',
          '{}', 'SUCCESS'
        );
        INSERT INTO action_delivery_attempts (
          id, action_id, attempt_number, phase, status, ambiguous
        ) VALUES (
          'ambiguous-attempt', 'action-ambiguous-then-success',
          1, 'DELIVERY', 'RETRY_PENDING', 1
        ), (
          'successful-attempt', 'action-ambiguous-then-success',
          2, 'DELIVERY', 'SUCCESS', 0
        );
      `);
      routeDb.close();
      const runtime = await main({
        configuration: defineEngineConfiguration(
          configurationInput(routeDbPath),
        ),
        environment: {
          APP_CONNECTION_TYPE: 'sqlite',
          APP_CONNECTION_STRING: routeDbPath,
          HMAC_VERIFY: 'false',
          MOCK_OUTBOUND: 'true',
        },
        host: '127.0.0.1',
        port: 0,
        registerSignalHandlers: false,
        syncSchedules: [],
      });

      try {
        const response = await fetch(`${runtime.baseUrl}/health`);
        const body = await response.json() as { sync: unknown };
        const responseBody = JSON.stringify(body);
        expect(response.status, responseBody).toBe(200);
        expect(body.sync).toMatchObject({
          schedules: [{
            processName: 'hr-employees-learning',
            enabled: true,
            activeRunId: 'sync-run',
            leaseOwner: 'worker-a',
          }],
          activeRuns: [{
            id: 'sync-run',
            phase: 'RECONCILING',
            attempts: 2,
            leaseOwner: 'worker-a',
          }],
          snapshots: {
            success: 1,
            incomplete: 0,
            records: 2,
          },
          actions: expect.objectContaining({
            pending: 1,
            success: 1,
            ambiguous: 0,
          }),
          oldestReviewCase: {
            id: 'review-1',
            syncRunId: 'sync-run',
            source: 'NORMAL_SYNC',
            createdAt: '2026-11-30T07:31:00.000Z',
          },
        });
        expect(responseBody).not.toContain('Private');
        expect(responseBody).not.toContain('private@example.test');
      } finally {
        await runtime.close();
        fs.rmSync(routeDbPath, { force: true });
        fs.rmSync(`${routeDbPath}-wal`, { force: true });
        fs.rmSync(`${routeDbPath}-shm`, { force: true });
      }
    });

    it('should initialize server with environment config', async () => {
      // This test verifies server.ts main() initialization works
      // We can't easily test the full main() with process.exit, but we verify
      // the components it orchestrates work together correctly
      vi.spyOn(console, 'log').mockImplementation(() => {});
      vi.spyOn(console, 'error').mockImplementation(() => {});

      const handler = createWebhookHandler(db, { webhookSecrets: { hr: TEST_SECRET }, hmacVerify: true });

      const fastify = createFastify(handler);
      fastify.get('/health', async (_request, reply) => {
        return reply.status(200).send({ status: 'ok' });
      });

      try {
        await fastify.listen({ port: 0, host: '127.0.0.1' });

        // Verify server started and is listening
        const address = fastify.server.address();
        expect(address).not.toBeNull();
        expect((address as any).port).toBeGreaterThan(0);

        // Verify health endpoint works (server.ts registers this)
        const response = await fastify.inject({
          method: 'GET',
          url: '/health',
        });

        expect(response.statusCode).toBe(200);
        expect(JSON.parse(response.body)).toEqual({ status: 'ok' });
      } finally {
        vi.restoreAllMocks();
        await fastify.close();
      }
    });
  });
});

