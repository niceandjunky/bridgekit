// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'crypto';
import { z } from 'zod';
import { ActionOperationRegistry } from '../../src/contracts/action-operation.js';
import {
  createPersonEmployeeActionOperationRegistry,
  getPersonEmployeeRegistry,
} from '../../../../apps/hr-learning/src/systems/contracts/person-employee.registry.js';
import {
  ProcessReactionRegistry,
  type ProcessReaction,
} from '../../src/contracts/process-reaction.js';
import {
  initializeDatabase,
  type DatabaseConnection,
} from '../../src/persistence/database.js';
import {
  createBridgekitProcessReactionRegistry,
} from '../../../../apps/hr-learning/src/systems/contribution.js';
import {
  AppDatabaseClient,
  AppClientError,
  MockAppClient,
} from '../../src/webhooks/app-client.js';
import { TARLogger } from '../../src/webhooks/tar-logger.js';
import { TriggerProcessor } from '../../src/webhooks/trigger-processor.js';
import {
  createEntityPersistenceContribution,
} from '../../src/contracts/entity-persistence.js';
import {
  personEmployeeEntityPersistence,
} from '../../../../apps/hr-learning/src/systems/app/entity-persistence.js';

let sequence = 0;
const adapterRegistry = new Map<
  string,
  Array<{ event: string; adapter: ProcessReaction }>
>();

function registerAdapter(
  system: string,
  event: string,
  adapter: ProcessReaction,
): void {
  const contributions = adapterRegistry.get(system) ?? [];
  contributions.push({ event, adapter });
  adapterRegistry.set(system, contributions);
}

function createProcessReactionRegistry(): ProcessReactionRegistry {
  const registry = new ProcessReactionRegistry();
  for (const [sourceSystem, contributions] of adapterRegistry) {
    for (const contribution of contributions) {
      registry.register(
        { sourceSystem, event: contribution.event },
        contribution.adapter,
      );
    }
  }
  return registry;
}

function uniqueSystem(): string {
  sequence += 1;
  return `trigger-processor-${sequence}`;
}

function adapter(
  targetSystem: string,
  mappingIntent?: {
    entityId: string;
    internalId: string;
    externalId?: string;
  },
): ProcessReaction {
  return {
    name: `${targetSystem}-adapter`,
    targetSystem,
    async prepare(trigger) {
      return trigger.payload;
    },
    transform() {
      return {
        operation: 'learning.createEmployee',
        payload: {
          employeeId: 'employee-1',
          firstName: 'Avery',
          lastName: 'Stone',
          email: 'avery@example.test',
        },
        ...(mappingIntent
          ? {
              mappingIntent: {
                ...mappingIntent,
                targetSystem,
              },
            }
          : {}),
      };
    },
  };
}

describe('TriggerProcessor', () => {
  let db: DatabaseConnection;
  let operationRegistry: ActionOperationRegistry;

  beforeEach(() => {
    db = initializeDatabase(
      ':memory:',
      getPersonEmployeeRegistry(),
      personEmployeeEntityPersistence,
    );
    operationRegistry = createPersonEmployeeActionOperationRegistry();
  });

  afterEach(() => {
    db.close();
  });

  function insertTrigger(
    system: string,
    event: string,
    payload: unknown = { id: 'source-1' },
    rawPayload = JSON.stringify(payload),
  ): string {
    const id = randomUUID();
    db.prepare(`
      INSERT INTO triggers (
        id, source_system, event_type, source_id, raw_payload, idempotency_key
      ) VALUES (?, ?, ?, ?, ?, ?)
    `).run(id, system, event, id, rawPayload, `${id}#trigger`);
    return id;
  }

  it('atomically records the complete Action set without delivering', async () => {
    const system = uniqueSystem();
    registerAdapter(system, 'created', adapter('learning'));
    registerAdapter(system, 'created', adapter('payroll'));
    const id = insertTrigger(system, 'created');

    expect(await new TriggerProcessor(db, {
      appClient: new MockAppClient(),
      operationRegistry,
      processReactionRegistry: createBridgekitProcessReactionRegistry(undefined, createProcessReactionRegistry()),
    }).processPending()).toBe(1);

    expect(db.prepare('SELECT status FROM triggers WHERE id = ?').get(id))
      .toEqual({ status: 'processed' });
    expect(db.prepare(`
      SELECT action_index, target_system, transformed_payload, operation, status
      FROM actions
      WHERE transaction_id = ?
      ORDER BY action_index
    `).all(id)).toEqual([
      {
        action_index: 0,
        target_system: 'learning',
        transformed_payload: '{"employeeId":"employee-1","firstName":"Avery","lastName":"Stone","email":"avery@example.test"}',
        operation: 'learning.createEmployee',
        status: 'PENDING',
      },
      {
        action_index: 1,
        target_system: 'payroll',
        transformed_payload: '{"employeeId":"employee-1","firstName":"Avery","lastName":"Stone","email":"avery@example.test"}',
        operation: 'learning.createEmployee',
        status: 'PENDING',
      },
    ]);
    expect(db.prepare('SELECT * FROM results WHERE transaction_id = ?').all(id))
      .toEqual([]);
  });

  it('supersedes only obsolete pending Actions for a newer HR event', async () => {
    const event = uniqueSystem();
    registerAdapter('hr', event, {
      name: `${event}-adapter`,
      targetSystem: 'learning',
      prepare(trigger) {
        return trigger.payload;
      },
      transform(_trigger, prepared) {
        const payload = prepared as {
          data: { id: number; email: string };
        };
        return {
          operation: 'learning.updateEmployee',
          targetId: 'learning-401',
          desireIntent: {
            entityId: 'entity-employee',
            internalId: 'employee-401',
            sourceSystem: 'hr',
            sourceExternalId: String(payload.data.id),
            sourceVersion: {
              kind: 'timestamp',
              value: String(
                (payload.data as Record<string, unknown>).updatedAt,
              ),
            },
          },
          payload: { email: payload.data.email },
          mappingIntent: {
            entityId: 'entity-employee',
            internalId: 'employee-401',
            targetSystem: 'learning',
            sourceSystem: 'hr',
            sourceExternalId: String(payload.data.id),
          },
        };
      },
    });
    const first = insertTrigger('hr', event, {
      data: {
        id: 401,
        email: 'first@example.com',
        updatedAt: '2026-11-29T06:00:00.000Z',
      },
    });
    const processor = new TriggerProcessor(db, {
      appClient: new MockAppClient(),
      operationRegistry,
      processReactionRegistry: createBridgekitProcessReactionRegistry(
        undefined,
        createProcessReactionRegistry(),
      ),
    });

    await processor.processPending();
    const second = insertTrigger('hr', event, {
      data: {
        id: 401,
        email: 'second@example.com',
        updatedAt: '2026-11-30T06:00:00.000Z',
      },
    });
    await processor.processPending();
    const stale = insertTrigger('hr', event, {
      data: {
        id: 401,
        email: 'stale@example.com',
        updatedAt: '2026-11-28T06:00:00.000Z',
      },
    });
    await processor.processPending();

    expect(db.prepare(`
      SELECT status, transformed_payload
      FROM actions
      WHERE transaction_id = ?
    `).get(first)).toEqual({
      status: 'SUPERSEDED',
      transformed_payload: JSON.stringify({ email: 'first@example.com' }),
    });
    expect(db.prepare(`
      SELECT status, transformed_payload
      FROM actions
      WHERE transaction_id = ?
    `).get(second)).toEqual({
      status: 'PENDING',
      transformed_payload: JSON.stringify({ email: 'second@example.com' }),
    });
    expect(db.prepare(`
      SELECT COUNT(*) AS count
      FROM actions
      WHERE transaction_id = ?
    `).get(stale)).toEqual({ count: 0 });
    expect(db.prepare(`
      SELECT transaction_id, status, response_payload
      FROM results
      WHERE transaction_id = ?
    `).all(first)).toEqual([]);
  });

  it('rejects a versionless event behind a complete snapshot', async () => {
    const event = uniqueSystem();
    registerAdapter('hr', event, {
      name: `${event}-adapter`,
      targetSystem: 'learning',
      prepare(trigger) {
        return trigger.payload;
      },
      transform() {
        return {
          operation: 'learning.updateEmployee',
          targetId: 'learning-402',
          payload: { email: 'webhook@example.com' },
          desireIntent: {
            entityId: 'entity-employee',
            internalId: 'employee-402',
            sourceSystem: 'hr',
            sourceExternalId: '402',
          },
        };
      },
    });
    db.recordDesireObservation({
      entityId: 'entity-employee',
      internalId: 'employee-402',
      sourceSystemId: 'hr',
      sourceExternalId: '402',
      targetSystemId: 'learning',
      observedAt: '2026-11-30T06:00:00.000Z',
      completeSnapshot: true,
      desiredSignature: JSON.stringify({
        email: 'snapshot@example.com',
      }),
    });
    const transactionId = insertTrigger('hr', event, {
      data: { id: 402, email: 'webhook@example.com' },
    });

    await new TriggerProcessor(db, {
      appClient: new MockAppClient(),
      operationRegistry,
      processReactionRegistry: createBridgekitProcessReactionRegistry(
        undefined,
        createProcessReactionRegistry(),
      ),
    }).processPending();

    expect(db.prepare(`
      SELECT COUNT(*) AS count
      FROM actions
      WHERE transaction_id = ?
    `).get(transactionId)).toEqual({ count: 0 });
  });

  it('rejects an incomparable version-kind change for one source record', () => {
    expect(db.recordDesireObservation({
      entityId: 'entity-employee',
      internalId: 'employee-409',
      sourceSystemId: 'hr',
      sourceExternalId: '409',
      targetSystemId: 'learning',
      sourceVersion: { kind: 'integer', value: '5' },
      observedAt: '2026-11-29T06:00:00.000Z',
      completeSnapshot: false,
      desiredSignature: 'integer-version',
    }).accepted).toBe(true);

    expect(db.recordDesireObservation({
      entityId: 'entity-employee',
      internalId: 'employee-409',
      sourceSystemId: 'hr',
      sourceExternalId: '409',
      targetSystemId: 'learning',
      sourceVersion: {
        kind: 'timestamp',
        value: '2026-11-30T06:00:00.000Z',
      },
      observedAt: '2026-11-30T06:00:00.000Z',
      completeSnapshot: false,
      desiredSignature: 'timestamp-version',
    })).toEqual({ accepted: false, generation: 1, superseded: false });
    expect(db.prepare(`
      SELECT source_version_kind, source_version
      FROM desire_observations
      WHERE source_external_id = '409'
    `).get()).toEqual({
      source_version_kind: 'integer',
      source_version: '5',
    });
  });

  it('keeps all Actions from one observation on the same generation', async () => {
    const event = uniqueSystem();
    registerAdapter('hr', event, {
      name: `${event}-batch`,
      targetSystem: 'learning',
      prepare(trigger) {
        return trigger.payload;
      },
      transform() {
        const desireIntent = {
          entityId: 'entity-employee',
          internalId: 'employee-403',
          sourceSystem: 'hr',
          sourceExternalId: '403',
          sourceVersion: {
            kind: 'timestamp',
            value: '2026-11-30T06:00:00.000Z',
          },
        };
        return [
          {
            operation: 'learning.updateEmployee',
            targetId: 'learning-403',
            payload: { email: 'new@example.com' },
            desireIntent,
          },
          {
            operation: 'learning.updateEmployee',
            targetId: 'learning-403',
            payload: { department: 'Research' },
            desireIntent,
          },
        ];
      },
    });
    const transactionId = insertTrigger('hr', event, {
      data: { id: 403, email: 'new@example.com', department: 'Research' },
    });

    await new TriggerProcessor(db, {
      appClient: new MockAppClient(),
      operationRegistry,
      processReactionRegistry: createBridgekitProcessReactionRegistry(
        undefined,
        createProcessReactionRegistry(),
      ),
    }).processPending();

    expect(db.prepare(`
      SELECT desire_generation
      FROM actions
      WHERE transaction_id = ?
      ORDER BY action_index
    `).all(transactionId)).toEqual([
      { desire_generation: 1 },
      { desire_generation: 1 },
    ]);
  });

  it('persists a Process Reaction batch as one complete Action set', async () => {
    const system = uniqueSystem();
    registerAdapter(system, 'created', {
      name: 'learning-batch',
      targetSystem: 'learning',
      async prepare(trigger) {
        return trigger.payload;
      },
      transform() {
        return [
          {
            operation: 'learning.createEmployee',
            payload: {
              employeeId: 'employee-1',
              firstName: 'Avery',
              lastName: 'Stone',
              email: 'avery@example.test',
            },
          },
          {
            operation: 'learning.updateEmployee',
            targetId: 'learning-2',
            payload: {
              email: 'jordan.updated@example.test',
            },
          },
        ];
      },
    });
    const id = insertTrigger(system, 'created');

    expect(await new TriggerProcessor(db, {
      appClient: new MockAppClient(),
      operationRegistry,
      processReactionRegistry: createBridgekitProcessReactionRegistry(
        undefined,
        createProcessReactionRegistry(),
      ),
    }).processPending()).toBe(1);

    expect(db.prepare(`
      SELECT action_index, operation, target_id
      FROM actions
      WHERE transaction_id = ?
      ORDER BY action_index
    `).all(id)).toEqual([
      {
        action_index: 0,
        operation: 'learning.createEmployee',
        target_id: null,
      },
      {
        action_index: 1,
        operation: 'learning.updateEmployee',
        target_id: 'learning-2',
      },
    ]);
  });

  it('uses only the injected Process Reaction registry', async () => {
    const system = uniqueSystem();
    const processReactionRegistry = new ProcessReactionRegistry();
    processReactionRegistry.register({
      sourceSystem: system,
      event: 'created',
    }, adapter('learning'));
    const id = insertTrigger(system, 'created');

    const processor = new TriggerProcessor(db, {
      appClient: new MockAppClient(),
      operationRegistry,
      processReactionRegistry,
    });

    expect(await processor.processPending()).toBe(1);
    expect(db.prepare(`
      SELECT action_index, target_system, operation
      FROM actions
      WHERE transaction_id = ?
    `).all(id)).toEqual([{
      action_index: 0,
      target_system: 'learning',
      operation: 'learning.createEmployee',
    }]);
  });

  it('terminally rejects malformed registered Process output', async () => {
    const system = uniqueSystem();
    const operationRegistry = new ActionOperationRegistry().register({
      operation: 'host.provisionMember',
      processOutputSchema: z.toJSONSchema(z.object({
        operation: z.literal('host.provisionMember'),
        payload: z.object({ memberId: z.string().min(1) }),
        targetId: z.string().min(1).optional(),
      })),
      driverInputSchema: z.toJSONSchema(z.object({
        operation: z.literal('host.provisionMember'),
      })),
    });
    registerAdapter(system, 'created', {
      name: 'host-provision-member',
      targetSystem: 'learning',
      async prepare() {
        return {};
      },
      transform() {
        return {
          operation: 'host.provisionMember',
          payload: {},
        };
      },
    });
    const id = insertTrigger(system, 'created');

    await new TriggerProcessor(db, {
      appClient: new MockAppClient(),
      operationRegistry,
      processReactionRegistry: createBridgekitProcessReactionRegistry(undefined, createProcessReactionRegistry()),
    }).processPending();

    expect(db.prepare(`
      SELECT status, processing_error
      FROM triggers
      WHERE id = ?
    `).get(id)).toEqual({
      status: 'failed',
      processing_error: expect.stringContaining('CONTRACT:'),
    });
    expect(db.prepare(`
      SELECT COUNT(*) AS count
      FROM actions
      WHERE transaction_id = ?
    `).get(id)).toEqual({ count: 0 });
  });

  it('persists a valid registered non-Employee operation', async () => {
    const system = uniqueSystem();
    const operationRegistry = new ActionOperationRegistry().register({
      operation: 'host.provisionMember',
      processOutputSchema: z.toJSONSchema(z.object({
        operation: z.literal('host.provisionMember'),
        payload: z.object({ memberId: z.string().min(1) }),
        targetId: z.string().min(1).optional(),
      })),
      driverInputSchema: z.toJSONSchema(z.object({
        operation: z.literal('host.provisionMember'),
      })),
    });
    registerAdapter(system, 'created', {
      name: 'host-provision-member',
      targetSystem: 'learning',
      async prepare() {
        return {};
      },
      transform() {
        return {
          operation: 'host.provisionMember',
          targetId: 'learning-member-42',
          payload: { memberId: 'member-42' },
        };
      },
    });
    const id = insertTrigger(system, 'created');

    await new TriggerProcessor(db, {
      appClient: new MockAppClient(),
      operationRegistry,
      processReactionRegistry: createBridgekitProcessReactionRegistry(undefined, createProcessReactionRegistry()),
    }).processPending();

    expect(db.prepare(`
      SELECT operation, target_id, transformed_payload, status
      FROM actions
      WHERE transaction_id = ?
    `).get(id)).toEqual({
      operation: 'host.provisionMember',
      target_id: 'learning-member-42',
      transformed_payload: '{"memberId":"member-42"}',
      status: 'PENDING',
    });
  });

  it('rejects a target identifier on legacy createEmployee output', async () => {
    const system = uniqueSystem();
    registerAdapter(system, 'created', {
      name: 'invalid-create-target',
      targetSystem: 'learning',
      async prepare() {
        return {};
      },
      transform() {
        return {
          operation: 'learning.createEmployee',
          targetId: 'unexpected-target',
          payload: {
            employeeId: 'employee-1',
            firstName: 'Avery',
            lastName: 'Stone',
            email: 'avery@example.test',
          },
        };
      },
    });
    const id = insertTrigger(system, 'created');

    await new TriggerProcessor(db, {
      appClient: new MockAppClient(),
      operationRegistry,
      processReactionRegistry: createBridgekitProcessReactionRegistry(undefined, createProcessReactionRegistry()),
    }).processPending();

    expect(db.prepare('SELECT status FROM triggers WHERE id = ?').get(id))
      .toEqual({ status: 'failed' });
    expect(db.prepare('SELECT COUNT(*) AS count FROM actions WHERE transaction_id = ?')
      .get(id)).toEqual({ count: 0 });
  });

  it('does not commit a partial Action set when one Adapter fails', async () => {
    const system = uniqueSystem();
    registerAdapter(system, 'created', adapter('a-learning'));
    registerAdapter(system, 'created', {
      name: 'broken',
      targetSystem: 'b-payroll',
      async prepare() {
        throw new Error('temporarily unavailable');
      },
      transform() {
        return { operation: 'learning.createEmployee', payload: {} };
      },
    });
    const id = insertTrigger(system, 'created');

    await new TriggerProcessor(db, {
      appClient: new MockAppClient(),
      operationRegistry,
      processReactionRegistry: createBridgekitProcessReactionRegistry(undefined, createProcessReactionRegistry()),
    }).processPending();

    expect(db.prepare(`
      SELECT COUNT(*) AS count
      FROM actions
      WHERE transaction_id = ?
    `).get(id)).toEqual({ count: 0 });
    expect(db.prepare(`
      SELECT status, processing_attempts
      FROM triggers
      WHERE id = ?
    `).get(id)).toEqual({ status: 'pending', processing_attempts: 1 });
  });

  it('rolls back canonical materialization when Action persistence fails', async () => {
    const id = insertTrigger('hr', 'new-employee-joins', {
      data: {
        id: 42,
        employeeId: 'employee-42',
        firstName: 'Avery',
        lastName: 'Stone',
        email: 'avery@example.test',
      },
    });

    const brokenLogger = new TARLogger();
    brokenLogger.logActionSet = () => {
      throw new Error('Action persistence unavailable');
    };

    await new TriggerProcessor(db, {
      appClient: new AppDatabaseClient(db),
      operationRegistry,
      processReactionRegistry: createBridgekitProcessReactionRegistry(undefined, createProcessReactionRegistry()),
      tarLogger: brokenLogger,
      entityPersistence: personEmployeeEntityPersistence,
    }).processPending();

    expect(db.prepare('SELECT COUNT(*) AS count FROM people').get())
      .toEqual({ count: 0 });
    expect(db.prepare('SELECT COUNT(*) AS count FROM employees').get())
      .toEqual({ count: 0 });
    expect(db.prepare(`
      SELECT COUNT(*) AS count
      FROM mappings
      WHERE entity_id = 'entity-employee' AND external_id = '42'
    `).get()).toEqual({ count: 0 });
    expect(db.prepare('SELECT COUNT(*) AS count FROM actions').get())
      .toEqual({ count: 0 });

    await new TriggerProcessor(db, {
      appClient: new AppDatabaseClient(db),
      operationRegistry,
      processReactionRegistry: createBridgekitProcessReactionRegistry(undefined, createProcessReactionRegistry()),
      entityPersistence: personEmployeeEntityPersistence,
    }).processPending();

    expect(db.prepare('SELECT COUNT(*) AS count FROM people').get())
      .toEqual({ count: 1 });
    expect(db.prepare('SELECT COUNT(*) AS count FROM employees').get())
      .toEqual({ count: 1 });
    expect(db.prepare(`
      SELECT internal_id, external_id
      FROM mappings
      WHERE entity_id = 'entity-employee'
        AND system_id = 'system-hr'
        AND external_id = '42'
        AND state = 'MAPPED'
    `).all()).toHaveLength(1);
    expect(db.prepare(`
      SELECT mapping_intent
      FROM actions
      WHERE transaction_id = ?
    `).get(id)).toEqual({
      mapping_intent: expect.stringContaining('"internalId":'),
    });
  });

  it('uses a host-supplied materializer through the public persistence seam', async () => {
    db.prepare(`
      INSERT OR IGNORE INTO systems (id, name, type)
      VALUES ('system-hr', 'HR', 'postgres')
    `).run();
    db.prepare(`
      INSERT OR IGNORE INTO entities (id, name, zod_schema)
      VALUES ('entity-employee', 'Employee', '{}')
    `).run();
    const materialize = vi.fn(() => ({
      internalId: 'host-employee-42',
    }));
    const entityPersistence = createEntityPersistenceContribution({
      mappingSystemIds: {
        hr: 'system-hr',
      },
      materializers: [{
        name: 'HostEmployeeMaterializer',
        entity: 'Employee',
        entityId: 'entity-employee',
        materialize,
      }],
    });
    const id = insertTrigger('hr', 'new-employee-joins', {
      data: {
        id: 42,
        employeeId: 'employee-42',
        firstName: 'Avery',
        lastName: 'Stone',
        email: 'avery@example.test',
      },
    });

    await new TriggerProcessor(db, {
      appClient: new AppDatabaseClient(db),
      operationRegistry,
      processReactionRegistry: createBridgekitProcessReactionRegistry(undefined, createProcessReactionRegistry()),
      entityPersistence,
    }).processPending();

    expect(materialize).toHaveBeenCalledOnce();
    expect(materialize).toHaveBeenCalledWith(
      expect.objectContaining({
        entityId: 'entity-employee',
        sourceExternalId: '42',
      }),
      expect.objectContaining({
        database: db,
      }),
    );
    expect(db.prepare(`
      SELECT internal_id, external_id
      FROM mappings
      WHERE entity_id = 'entity-employee'
        AND system_id = 'system-hr'
    `).get()).toEqual({
      internal_id: 'host-employee-42',
      external_id: '42',
    });
    expect(db.prepare('SELECT COUNT(*) AS count FROM people').get())
      .toEqual({ count: 0 });
    expect(db.prepare('SELECT COUNT(*) AS count FROM actions WHERE transaction_id = ?')
      .get(id)).toEqual({ count: 1 });
  });

  it('retries the complete Trigger stage without duplicating Actions', async () => {
    const system = uniqueSystem();
    registerAdapter(system, 'created', {
      name: 'eventually-ready',
      targetSystem: 'learning',
      async prepare() {
        if (prepared === false) {
          prepared = true;
          throw new AppClientError(
            'resolveMapping',
            'DATABASE_UNAVAILABLE',
            new Error('database locked'),
          );
        }
        return {};
      },
      transform() {
        return {
          operation: 'learning.createEmployee',
          payload: {
            employeeId: 'employee-1',
            firstName: 'Avery',
            lastName: 'Stone',
            email: 'avery@example.test',
          },
        };
      },
    });
    let prepared = false;
    const id = insertTrigger(system, 'created');
    const processor = new TriggerProcessor(db, {
      appClient: new MockAppClient(),
      operationRegistry,
      processReactionRegistry: createBridgekitProcessReactionRegistry(undefined, createProcessReactionRegistry()),
    });

    await processor.processPending();
    await processor.processPending();

    expect(db.prepare('SELECT status, processing_attempts FROM triggers WHERE id = ?').get(id))
      .toEqual({ status: 'processed', processing_attempts: 2 });
    expect(db.prepare('SELECT COUNT(*) AS count FROM actions WHERE transaction_id = ?').get(id))
      .toEqual({ count: 1 });
  });

  it('marks terminal preparation and transformation failures as failed', async () => {
    const terminal = uniqueSystem();
    registerAdapter(terminal, 'created', {
      name: 'invalid',
      targetSystem: 'learning',
      async prepare() {
        throw new AppClientError(
          'resolveMapping',
          'MAPPING_NOT_FOUND',
          new Error('required target mapping is missing'),
        );
      },
      transform() {
        return { operation: 'learning.createEmployee', payload: {} };
      },
    });
    const invalid = insertTrigger(terminal, 'created');

    const transform = uniqueSystem();
    registerAdapter(transform, 'created', {
      name: 'transform-fails',
      targetSystem: 'learning',
      async prepare() {
        return {};
      },
      transform() {
        throw new Error('cannot transform');
      },
    });
    const transformId = insertTrigger(transform, 'created');

    await new TriggerProcessor(db, {
      appClient: new MockAppClient(),
      operationRegistry,
      processReactionRegistry: createBridgekitProcessReactionRegistry(undefined, createProcessReactionRegistry()),
    }).processPending();

    expect(db.prepare('SELECT status FROM triggers WHERE id IN (?, ?) ORDER BY id').all(
      invalid,
      transformId,
    ).map((row) => (row as { status: string }).status).sort()).toEqual([
      'failed',
      'failed',
    ]);
    expect(db.prepare('SELECT COUNT(*) AS count FROM actions').get())
      .toEqual({ count: 0 });
  });

  it('stops retrying a Trigger at the configured whole-stage cap', async () => {
    const system = uniqueSystem();
    registerAdapter(system, 'created', {
      name: 'unavailable',
      targetSystem: 'learning',
      async prepare() {
        throw new Error('database unavailable');
      },
      transform() {
        return { operation: 'learning.createEmployee', payload: {} };
      },
    });
    const id = insertTrigger(system, 'created');
    const processor = new TriggerProcessor(db, {
      appClient: new MockAppClient(),
      operationRegistry,
      processReactionRegistry: createBridgekitProcessReactionRegistry(undefined, createProcessReactionRegistry()),
      maxAttempts: 2,
    });

    await processor.processPending();
    await processor.processPending();
    await processor.processPending();

    expect(db.prepare(`
      SELECT status, processing_attempts, processing_error
      FROM triggers
      WHERE id = ?
    `).get(id)).toEqual({
      status: 'failed',
      processing_attempts: 2,
      processing_error: 'PROCESSING_ATTEMPTS_EXHAUSTED: INTERNAL: database unavailable',
    });
  });

  it('completes a Trigger with no matching Adapters and no Actions', async () => {
    const id = insertTrigger(uniqueSystem(), 'unrouted');

    await new TriggerProcessor(db, {
      appClient: new MockAppClient(),
      operationRegistry,
      processReactionRegistry: createBridgekitProcessReactionRegistry(undefined, createProcessReactionRegistry()),
    }).processPending();

    expect(db.prepare('SELECT status FROM triggers WHERE id = ?').get(id))
      .toEqual({ status: 'processed' });
    expect(db.prepare('SELECT COUNT(*) AS count FROM actions').get())
      .toEqual({ count: 0 });
  });

  it('continues the batch after invalid Trigger JSON and records it terminally failed', async () => {
    const system = uniqueSystem();
    registerAdapter(system, 'created', adapter('learning'));
    const bad = insertTrigger(system, 'created', undefined, 'not-json');
    const good = insertTrigger(system, 'created');

    const processed = await new TriggerProcessor(db, {
      appClient: new MockAppClient(),
      operationRegistry,
      processReactionRegistry: createBridgekitProcessReactionRegistry(undefined, createProcessReactionRegistry()),
    }).processPending();

    expect(processed).toBe(1);
    expect(db.prepare('SELECT status FROM triggers WHERE id = ?').get(bad))
      .toEqual({ status: 'failed' });
    expect(db.prepare('SELECT status FROM triggers WHERE id = ?').get(good))
      .toEqual({ status: 'processed' });
  });

  it('reclaims stale processing claims but leaves fresh claims alone', async () => {
    const system = uniqueSystem();
    registerAdapter(system, 'created', adapter('learning'));
    const stale = insertTrigger(system, 'created');
    const fresh = insertTrigger(system, 'created');
    db.prepare(`
      UPDATE triggers
      SET status = 'processing', processing_started_at = '2000-01-01 00:00:00'
      WHERE id = ?
    `).run(stale);
    db.prepare(`
      UPDATE triggers
      SET status = 'processing', processing_started_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(fresh);

    expect(await new TriggerProcessor(db, {
      appClient: new MockAppClient(),
      operationRegistry,
      processReactionRegistry: createBridgekitProcessReactionRegistry(undefined, createProcessReactionRegistry()),
    }).processPending()).toBe(1);
    expect(db.prepare('SELECT status FROM triggers WHERE id = ?').get(stale))
      .toEqual({ status: 'processed' });
    expect(db.prepare('SELECT status FROM triggers WHERE id = ?').get(fresh))
      .toEqual({ status: 'processing' });
  });
});
