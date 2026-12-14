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
import { EngineWebhookAcceptor } from '../../src/webhooks/webhook-acceptor.js';
import { getSyncEngineTar } from '../../src/persistence/engine-tar.js';
import { TriggerProcessor } from '../../src/workflows/trigger-processor.js';
import { MockAppClient } from '../../src/workflows/app-client.js';
import {
  ProcessReactionRegistry,
  type ProcessReaction,
} from '../../src/contracts/process-reaction.js';
import {
  createFixtureActionOperationRegistry,
  createFixtureProcessReactionRegistry,
  getFixtureRegistry,
} from '../support/fixture-contracts.js';
import {
  initializeDatabase as initializeDatabaseWithContribution,
  type DatabaseConnection,
} from '../../src/persistence/database.js';
import { ActionDelivery } from '../../src/workflows/action-delivery.js';
import {
  fixtureEntityPersistence,
} from '../support/fixture-persistence.js';
import {
  runEntityPersistenceMigrations,
} from '../../src/contracts/entity-persistence.js';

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
  const database = initializeDatabaseWithContribution(
    dbPath,
    getFixtureRegistry(),
    fixtureEntityPersistence,
  );
  runEntityPersistenceMigrations(
    database,
    fixtureEntityPersistence,
    getFixtureRegistry(),
  );
  return database;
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
  targetSystem: 'archive',
  async prepare(trigger) {
    return trigger.payload;
  },
  transform() {
    return {
      operation: 'destination.createProfile',
      payload: {
        recordKey: 'rec-123',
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
    type: 'com.origin.profile.joined',
    source: 'https://example.com/origin',
    id: randomUUID(),
    time: new Date().toISOString(),
    datacontenttype: 'application/json',
    data: {
      id: 123,
      recordKey: 'rec-123',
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
    registerAdapter('origin', 'record-created', testAdapter);
  });

  beforeEach(() => {
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    db = initializeDatabase(':memory:');

    const config: WebhookHandlerConfig = {
      webhookSecrets: {
        origin: TEST_SECRET,
      },
    };

    handler = new WebhookHandler(
      config,
      new PayloadValidator(),
      new EngineWebhookAcceptor(getSyncEngineTar(db)),
    );
  });

  afterEach(() => {
    warnSpy.mockRestore();
    db.close();
  });

  async function ingest(event: Record<string, unknown>) {
    const signature = signPayload(event, TEST_SECRET);
    return handler.handleWebhook(
      'origin',
      'record-created',
      event,
      JSON.stringify(event),
      signature,
    );
  }

  async function processTriggers() {
    const processed = await new TriggerProcessor(db, {
      appClient: new MockAppClient(),
      operationRegistry: createFixtureActionOperationRegistry(),
      processReactionRegistry: createFixtureProcessReactionRegistry(
        createProcessReactionRegistry(),
      ),
      entityPersistence: fixtureEntityPersistence,
    }).processPending();
    await new ActionDelivery(db, {
      appClient: new MockAppClient(),
      operationRegistry: createFixtureActionOperationRegistry(),
      deliver: async () => ({
        status: 'success',
        transportMetadata: { httpStatus: 200, body: {} },
      }),
    }).processPending();
    return processed;
  }

  describe('TAR sequence', () => {
    it('waits for durable Trigger persistence before accepting', async () => {
      let releasePersistence: (() => void) | undefined;
      let markPersistenceEntered: (() => void) | undefined;
      const persistenceEntered = new Promise<void>((resolve) => {
        markPersistenceEntered = resolve;
      });
      const persistenceBlocked = new Promise<void>((resolve) => {
        releasePersistence = resolve;
      });
      const tar = getSyncEngineTar(db);
      handler = new WebhookHandler(
        {
          webhookSecrets: {
            origin: TEST_SECRET,
          },
        },
        new PayloadValidator(),
        new EngineWebhookAcceptor(
          {
            async acceptWebhook(input) {
              markPersistenceEntered?.();
              await persistenceBlocked;
              return tar.acceptWebhook(input);
            },
          },
        ),
      );

      let settled = false;
      const ingestion = ingest(createValidCloudEvent()).then((result) => {
        settled = true;
        return result;
      });

      await persistenceEntered;
      expect(settled).toBe(false);
      releasePersistence?.();
      await expect(ingestion).resolves.toMatchObject({
        outcome: 'ACCEPTED',
      });
    });

    it('should log Trigger -> Action -> Result in correct order', async () => {
      const ingested = await ingest(createValidCloudEvent());

      expect(ingested.outcome).toBe('ACCEPTED');
      if (ingested.outcome !== 'ACCEPTED') {
        throw new Error('Expected accepted webhook');
      }
      const transactionId = ingested.triggerId;

      // Trigger is logged synchronously on ingestion
      const trigger = db
        .prepare('SELECT * FROM triggers WHERE id = ?')
        .get(transactionId) as TriggerRow | undefined;
      expect(trigger).toBeDefined();
      expect(trigger!.source_system).toBe('origin');
      expect(trigger!.event_type).toBe('record-created');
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
      expect(action!.target_system).toBe('archive');
      expect(action!.action_index).toBe(0);

      const result = db
        .prepare('SELECT * FROM results WHERE transaction_id = ?')
        .get(transactionId) as ResultRow | undefined;
      expect(result).toBeDefined();
      expect(result!.status).toBe('SUCCESS');
      expect(result!.action_index).toBe(action!.action_index);
    });

    it('should use same transactionId across Trigger, Action, Result', async () => {
      const ingested = await ingest(createValidCloudEvent());
      if (ingested.outcome !== 'ACCEPTED') {
        throw new Error('Expected accepted webhook');
      }
      const transactionId = ingested.triggerId;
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
      expect(first.outcome).toBe('ACCEPTED');
      await processTriggers();

      const actionsAfterFirst = db
        .prepare('SELECT COUNT(*) as count FROM actions')
        .get() as { count: number };
      expect(actionsAfterFirst.count).toBe(2);

      const second = await ingest(event);
      expect(second).toEqual({ outcome: 'DUPLICATE' });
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
        (candidate) => (candidate as { target_system: string }).target_system === 'archive',
      ) as ActionRow | undefined;
      expect(action).toBeDefined();
      expect(action!.target_system).toBe('archive');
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
      const ingested = await ingest(createValidCloudEvent());
      if (ingested.outcome !== 'ACCEPTED') {
        throw new Error('Expected accepted webhook');
      }
      const transactionId = ingested.triggerId;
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
