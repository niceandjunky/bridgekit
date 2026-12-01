// SPDX-License-Identifier: Apache-2.0
/**
 * TAR Logging Tests
 * 
 * Tests the Trigger -> Action -> Result logging sequence:
 * - Trigger logged on ingestion, Action/Result produced by TriggerProcessor
 * - Deduplicated events produce no additional Actions
 * - TAR sequence maintained with same transactionId
 */

import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { createHmac, randomUUID } from 'crypto';
import { WebhookHandler, WebhookHandlerConfig } from '../../src/webhooks/handler.js';
import { PayloadValidator } from '../../src/webhooks/payload-validator.js';
import { DeduplicationEngine } from '../../src/webhooks/deduplication-engine.js';
import { TARLogger } from '../../src/webhooks/tar-logger.js';
import { TriggerProcessor } from '../../src/webhooks/trigger-processor.js';
import { MockAppClient } from '../../src/webhooks/app-client.js';
import {
  ProcessReactionRegistry,
  type ProcessReaction,
} from '../../src/contracts/process-reaction.js';
import {
  createBridgekitProcessReactionRegistry,
} from '../../../../apps/hr-learning/src/systems/contribution.js';
import {
  initializeDatabase as initializeDatabaseWithContribution,
  type DatabaseConnection,
} from '../../src/persistence/database.js';
import { ActionDelivery } from '../../src/webhooks/action-delivery.js';
import {
  createPersonEmployeeActionOperationRegistry,
  getPersonEmployeeRegistry,
} from '../../../../apps/hr-learning/src/systems/contracts/person-employee.registry.js';
import {
  personEmployeeEntityPersistence,
} from '../../../../apps/hr-learning/src/systems/app/entity-persistence.js';

const TEST_SECRET = 'test-webhook-secret';
const registeredAdapters: Array<{
  sourceSystem: string;
  event: string;
  adapter: ProcessReaction;
}> = [];

function registerAdapter(
  sourceSystem: string,
  event: string,
  adapter: ProcessReaction,
): void {
  registeredAdapters.push({ sourceSystem, event, adapter });
}

function createProcessReactionRegistry(): ProcessReactionRegistry {
  const registry = new ProcessReactionRegistry();
  for (const { sourceSystem, event, adapter } of registeredAdapters) {
    registry.register({ sourceSystem, event }, adapter);
  }
  return registry;
}

function initializeDatabase(dbPath?: string): DatabaseConnection {
  return initializeDatabaseWithContribution(
    dbPath,
    getPersonEmployeeRegistry(),
    personEmployeeEntityPersistence,
  );
}

interface TriggerRow {
  id: string;
  source_system: string;
  event_type: string;
  status: string;
}

interface ActionRow {
  transaction_id: string;
  target_system: string;
  action_index: number;
  transformed_payload: string | null;
  created_at: string;
}

interface ResultRow {
  transaction_id: string;
  status: string;
  action_index: number;
  http_status: number | null;
  created_at: string;
}

const testAdapter: ProcessReaction = {
  name: 'tar-logging-test-adapter',
  targetSystem: 'cornerstone',
  async prepare(trigger) {
    return trigger.payload;
  },
  transform() {
    return {
      operation: 'learning.createEmployee',
      payload: {
        employeeId: 'emp-123',
        firstName: 'Jane',
        lastName: 'Doe',
        email: 'jane.doe@example.com',
      },
    };
  },
};

function createValidCloudEvent(overrides: Record<string, unknown> = {}) {
  return {
    specversion: '1.0',
    type: 'com.hr.employee.joined',
    source: 'https://example.com/hr',
    id: randomUUID(),
    time: new Date().toISOString(),
    datacontenttype: 'application/json',
    data: {
      id: 123,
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

describe('TAR Logging', () => {
  let handler: WebhookHandler;
  let db: DatabaseConnection;
  let warnSpy: ReturnType<typeof vi.spyOn>;

  beforeAll(() => {
    registerAdapter('hr', 'new-employee-joins', testAdapter);
  });

  beforeEach(() => {
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    db = initializeDatabase(':memory:');

    const config: WebhookHandlerConfig = {
      webhookSecrets: {
        hr: TEST_SECRET,
      },
    };

    handler = new WebhookHandler(
      db,
      config,
      new PayloadValidator(),
      new DeduplicationEngine(),
      new TARLogger(),
    );
  });

  afterEach(() => {
    warnSpy.mockRestore();
    db.close();
  });

  async function ingest(event: Record<string, unknown>) {
    const signature = signPayload(event, TEST_SECRET);
    return handler.handleWebhook(
      'hr',
      'new-employee-joins',
      event,
      JSON.stringify(event),
      signature,
    );
  }

  async function processTriggers() {
    const processed = await new TriggerProcessor(db, {
      appClient: new MockAppClient(),
      operationRegistry: createPersonEmployeeActionOperationRegistry(),
      processReactionRegistry: createBridgekitProcessReactionRegistry(undefined, createProcessReactionRegistry()),
      entityPersistence: personEmployeeEntityPersistence,
    }).processPending();
    await new ActionDelivery(db, {
      appClient: new MockAppClient(),
      operationRegistry: createPersonEmployeeActionOperationRegistry(),
      deliver: async () => ({
        status: 'success',
        transportMetadata: { httpStatus: 200, body: {} },
      }),
    }).processPending();
    return processed;
  }

  describe('TAR sequence', () => {
    it('should log Trigger -> Action -> Result in correct order', async () => {
      const ingested = await ingest(createValidCloudEvent());

      expect(ingested.statusCode).toBe(202);
      const transactionId = ingested.transactionId;

      // Trigger is logged synchronously on ingestion
      const trigger = db
        .prepare('SELECT * FROM triggers WHERE id = ?')
        .get(transactionId) as TriggerRow | undefined;
      expect(trigger).toBeDefined();
      expect(trigger!.source_system).toBe('hr');
      expect(trigger!.event_type).toBe('new-employee-joins');
      expect(trigger!.status).toBe('pending');

      // Action and Result are produced by the TriggerProcessor
      expect(await processTriggers()).toBe(1);

      const processed = db
        .prepare('SELECT status FROM triggers WHERE id = ?')
        .get(transactionId) as Pick<TriggerRow, 'status'>;
      expect(processed.status).toBe('processed');

      const action = db
        .prepare('SELECT * FROM actions WHERE transaction_id = ?')
        .get(transactionId) as ActionRow | undefined;
      expect(action).toBeDefined();
      expect(action!.target_system).toBe('cornerstone');
      expect(action!.action_index).toBe(0);

      const result = db
        .prepare('SELECT * FROM results WHERE transaction_id = ?')
        .get(transactionId) as ResultRow | undefined;
      expect(result).toBeDefined();
      expect(result!.status).toBe('SUCCESS');
      expect(result!.action_index).toBe(action!.action_index);
    });

    it('should use same transactionId across Trigger, Action, Result', async () => {
      const { transactionId } = await ingest(createValidCloudEvent());
      await processTriggers();

      const trigger = db
        .prepare('SELECT id FROM triggers WHERE id = ?')
        .get(transactionId) as Pick<TriggerRow, 'id'>;
      const action = db
        .prepare('SELECT transaction_id FROM actions WHERE transaction_id = ?')
        .get(transactionId) as Pick<ActionRow, 'transaction_id'>;
      const result = db
        .prepare('SELECT transaction_id FROM results WHERE transaction_id = ?')
        .get(transactionId) as Pick<ResultRow, 'transaction_id'>;

      expect(trigger.id).toBe(transactionId);
      expect(action.transaction_id).toBe(transactionId);
      expect(result.transaction_id).toBe(transactionId);
    });

    it('should not log Action/Result for duplicate events', async () => {
      const event = createValidCloudEvent();

      const first = await ingest(event);
      expect(first.statusCode).toBe(202);
      await processTriggers();

      const actionsAfterFirst = db
        .prepare('SELECT COUNT(*) as count FROM actions')
        .get() as { count: number };
      expect(actionsAfterFirst.count).toBe(2);

      const second = await ingest(event);
      expect(second.statusCode).toBe(202);
      expect(second.transactionId).not.toBe(first.transactionId);
      await processTriggers();

      const actionsAfterSecond = db
        .prepare('SELECT COUNT(*) as count FROM actions')
        .get() as { count: number };
      expect(actionsAfterSecond.count).toBe(2);
    });
  });

  describe('Action logging', () => {
    it('should log Action after deduplication passes', async () => {
      await ingest(createValidCloudEvent());
      await processTriggers();

      const actions = db.prepare('SELECT * FROM actions').all();
      expect(actions.length).toBe(2);

      const action = actions.find(
        (candidate) => (candidate as { target_system: string }).target_system === 'cornerstone',
      ) as ActionRow | undefined;
      expect(action).toBeDefined();
      expect(action!.target_system).toBe('cornerstone');
      expect(action!.created_at).toBeDefined();
    });

    it('should store the transformed payload on the Action', async () => {
      await ingest(createValidCloudEvent());
      await processTriggers();

      const action = db
        .prepare('SELECT transformed_payload FROM actions')
        .get() as Pick<ActionRow, 'transformed_payload'>;
      expect(JSON.parse(action.transformed_payload ?? 'null')).toBeDefined();
    });
  });

  describe('Result logging', () => {
    it('should log Result with SUCCESS status after processing', async () => {
      await ingest(createValidCloudEvent());
      await processTriggers();

      const result = db.prepare('SELECT * FROM results').get() as ResultRow | undefined;
      expect(result).toBeDefined();
      expect(result!.status).toBe('SUCCESS');
      expect(result!.http_status).toBe(200);
      expect(result!.created_at).toBeDefined();
    });

    it('should reference correct Action in Result', async () => {
      const { transactionId } = await ingest(createValidCloudEvent());
      await processTriggers();

      const action = db
        .prepare('SELECT action_index FROM actions WHERE transaction_id = ?')
        .get(transactionId) as { action_index: number };
      const result = db
        .prepare('SELECT action_index FROM results WHERE transaction_id = ?')
        .get(transactionId) as { action_index: number };

      expect(result.action_index).toBe(action.action_index);
    });
  });
});
