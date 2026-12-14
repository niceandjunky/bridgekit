// SPDX-License-Identifier: Apache-2.0
import { randomUUID, createHmac } from 'crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ProcessReactionRegistry,
  type ProcessReaction,
} from '@niceandjunky/bridgekit-engine';
import {
  createBridgekitProcessReactionRegistry,
} from '../../apps/example/src/systems/contribution.js';
import {
  initializeDatabase,
  type DatabaseConnection,
} from '../../packages/engine/src/persistence/database.js';
import { MockAppClient } from '../../packages/engine/src/workflows/app-client.js';
import {
  EngineWebhookAcceptor,
} from '../../packages/engine/src/webhooks/webhook-acceptor.js';
import {
  getSyncEngineTar,
} from '../../packages/engine/src/persistence/engine-tar.js';
import {
  WebhookHandler,
  type WebhookResult,
} from '../../packages/engine/src/webhooks/handler.js';
import { PayloadValidator } from '../../packages/engine/src/webhooks/payload-validator.js';
import { TriggerProcessor } from '../../packages/engine/src/workflows/trigger-processor.js';
import { ActionDelivery } from '../../packages/engine/src/workflows/action-delivery.js';
import {
  createPersonEmployeeActionOperationRegistry,
} from '../../apps/example/src/systems/contracts/person-employee.registry.js';

const TEST_SECRET = 'test-webhook-secret';
const SOURCE_SYSTEM = 'integration-local';
const EVENT_TYPE = 'employee-created';

const testAdapter: ProcessReaction = {
  name: 'integration-local-adapter',
  targetSystem: 'learning',
  async prepare(trigger) {
    return trigger.payload;
  },
  transform(_trigger, _prepared) {
    return {
      operation: 'learning.createEmployee',
      payload: {
        employeeId: 'employee-1',
        firstName: 'Avery',
        lastName: 'Stone',
        email: 'employee@example.test',
      },
    };
  },
};

function cloudEvent(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    specversion: '1.0',
    type: 'com.integration.employee.created',
    source: `https://${SOURCE_SYSTEM}.example.test`,
    id: randomUUID(),
    time: new Date().toISOString(),
    datacontenttype: 'application/json',
    data: {
      employeeId: `employee-${randomUUID()}`,
      email: 'employee@example.test',
    },
    ...overrides,
  };
}

function signature(payload: unknown): string {
  return createHmac('sha256', TEST_SECRET)
    .update(JSON.stringify(payload))
    .digest('hex');
}

function acceptedTriggerId(result: WebhookResult): string {
  if (result.outcome !== 'ACCEPTED') {
    throw new Error('Expected accepted webhook');
  }
  return result.triggerId;
}

describe('local TAR integration', () => {
  let database: DatabaseConnection;
  let handler: WebhookHandler;
  let processor: TriggerProcessor;
  let delivery: ActionDelivery;

  function createProcessReactionRegistry(): ProcessReactionRegistry {
    const registry = new ProcessReactionRegistry();
    registry.register(
      { sourceSystem: SOURCE_SYSTEM, event: EVENT_TYPE },
      testAdapter,
    );
    return createBridgekitProcessReactionRegistry(undefined, registry);
  }

  beforeEach(() => {
    database = initializeDatabase(':memory:');
    handler = new WebhookHandler(
      { webhookSecrets: { [SOURCE_SYSTEM]: TEST_SECRET }, hmacVerify: true },
      new PayloadValidator(),
      new EngineWebhookAcceptor(getSyncEngineTar(database)),
    );
    processor = new TriggerProcessor(database, {
      appClient: new MockAppClient(),
      operationRegistry: createPersonEmployeeActionOperationRegistry(),
      processReactionRegistry: createProcessReactionRegistry(),
    });
    delivery = new ActionDelivery(database, {
      appClient: new MockAppClient(),
      operationRegistry: createPersonEmployeeActionOperationRegistry(),
      deliver: async () => ({
        status: 'success',
        transportMetadata: {
          httpStatus: 200,
          body: { id: 'learning-employee-1' },
        },
      }),
    });
  });

  afterEach(() => {
    database.close();
  });

  it('persists Trigger, Action, and Result in the APP Database', async () => {
    const payload = cloudEvent();
    const accepted = await handler.handleWebhook(
      SOURCE_SYSTEM,
      EVENT_TYPE,
      payload,
      JSON.stringify(payload),
      signature(payload),
    );

    expect(accepted).toMatchObject({ outcome: 'ACCEPTED' });
    const transactionId = acceptedTriggerId(accepted);
    await processor.processPending();
    await delivery.processPending();

    const trigger = database.prepare(
      'SELECT id, status FROM triggers WHERE id = ?',
    ).get(transactionId);
    const action = database.prepare(`
      SELECT transaction_id, action_index, target_system
      FROM actions
      WHERE transaction_id = ?
    `).get(transactionId);
    const result = database.prepare(`
      SELECT transaction_id, action_index, status, http_status
      FROM results
      WHERE transaction_id = ?
    `).get(transactionId);

    expect(trigger).toEqual({
      id: transactionId,
      status: 'processed',
    });
    expect(action).toEqual({
      transaction_id: transactionId,
      action_index: 0,
      target_system: 'learning',
    });
    expect(result).toEqual({
      transaction_id: transactionId,
      action_index: 0,
      status: 'SUCCESS',
      http_status: 200,
    });
  });

  it('deduplicates an identical source event without creating another TAR record', async () => {
    const payload = cloudEvent();
    const rawPayload = JSON.stringify(payload);
    const payloadSignature = signature(payload);

    const first = await handler.handleWebhook(
      SOURCE_SYSTEM,
      EVENT_TYPE,
      payload,
      rawPayload,
      payloadSignature,
    );
    const duplicate = await handler.handleWebhook(
      SOURCE_SYSTEM,
      EVENT_TYPE,
      payload,
      rawPayload,
      payloadSignature,
    );
    await processor.processPending();
    await delivery.processPending();

    expect(first.outcome).toBe('ACCEPTED');
    expect(duplicate).toEqual({
      outcome: 'DUPLICATE',
    });
    expect(database.prepare(
      'SELECT COUNT(*) AS count FROM triggers',
    ).get()).toEqual({ count: 1 });
    expect(database.prepare(
      'SELECT COUNT(*) AS count FROM actions',
    ).get()).toEqual({ count: 1 });
    expect(database.prepare(
      'SELECT COUNT(*) AS count FROM results',
    ).get()).toEqual({ count: 1 });
  });

  it('processes sequential events without combining their local records', async () => {
    const transactionIds: string[] = [];

    for (let index = 0; index < 3; index += 1) {
      const payload = cloudEvent({
        data: { employeeId: `employee-${index}` },
      });
      const accepted = await handler.handleWebhook(
        SOURCE_SYSTEM,
        EVENT_TYPE,
        payload,
        JSON.stringify(payload),
        signature(payload),
      );
      transactionIds.push(acceptedTriggerId(accepted));
    }

    expect(await processor.processPending()).toBe(3);
    expect(await delivery.processPending()).toBe(3);
    for (const transactionId of transactionIds) {
      expect(database.prepare(`
        SELECT COUNT(*) AS count
        FROM actions
        WHERE transaction_id = ?
      `).get(transactionId)).toEqual({ count: 1 });
      expect(database.prepare(`
        SELECT COUNT(*) AS count
        FROM results
        WHERE transaction_id = ?
      `).get(transactionId)).toEqual({ count: 1 });
    }
  });
});
