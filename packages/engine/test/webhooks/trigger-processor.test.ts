// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'crypto';
import { z } from 'zod';
import { ActionOperationRegistry } from '../../src/contracts/action-operation.js';
import {
  createFixtureActionOperationRegistry,
  createFixtureProcessReactionRegistry,
  getFixtureRegistry,
} from '../support/fixture-contracts.js';
import {
  ProcessReactionRegistry,
  type ProcessReaction,
} from '../../src/contracts/process-reaction.js';
import {
  initializeDatabase,
  type DatabaseConnection,
} from '../../src/persistence/database.js';
import {
  executeSyncPersistenceTestCommand,
} from '../support/sync-command.js';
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
  fixtureEntityPersistence,
} from '../support/fixture-persistence.js';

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
        operation: 'destination.createProfile',
        payload: {
          recordKey: 'profile-1',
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
      getFixtureRegistry(),
      fixtureEntityPersistence,
    );
    operationRegistry = createFixtureActionOperationRegistry();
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
    registerAdapter(system, 'created', adapter('destination'));
    registerAdapter(system, 'created', adapter('payroll'));
    const id = insertTrigger(system, 'created');

    expect(await new TriggerProcessor(db, {
      appClient: new MockAppClient(),
      operationRegistry,
      processReactionRegistry: createFixtureProcessReactionRegistry(
        createProcessReactionRegistry(),
      ),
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
        target_system: 'destination',
        transformed_payload: '{"recordKey":"profile-1","firstName":"Avery","lastName":"Stone","email":"avery@example.test"}',
        operation: 'destination.createProfile',
        status: 'PENDING',
      },
      {
        action_index: 1,
        target_system: 'payroll',
        transformed_payload: '{"recordKey":"profile-1","firstName":"Avery","lastName":"Stone","email":"avery@example.test"}',
        operation: 'destination.createProfile',
        status: 'PENDING',
      },
    ]);
    expect(db.prepare('SELECT * FROM results WHERE transaction_id = ?').all(id))
      .toEqual([]);
  });

  it('supersedes only obsolete pending Actions for a newer Origin event', async () => {
    const event = uniqueSystem();
    registerAdapter('origin', event, {
      name: `${event}-adapter`,
      targetSystem: 'destination',
      prepare(trigger) {
        return trigger.payload;
      },
      transform(_trigger, prepared) {
        const payload = prepared as {
          data: { id: number; email: string };
        };
        return {
          operation: 'destination.updateProfile',
          targetId: 'destination-401',
          desireIntent: {
            entityId: 'entity-profile',
            internalId: 'profile-401',
            sourceSystem: 'origin',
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
            entityId: 'entity-profile',
            internalId: 'profile-401',
            targetSystem: 'destination',
            sourceSystem: 'origin',
            sourceExternalId: String(payload.data.id),
          },
        };
      },
    });
    const first = insertTrigger('origin', event, {
      data: {
        id: 401,
        email: 'first@example.com',
        updatedAt: '2026-11-29T06:00:00.000Z',
      },
    });
    const processor = new TriggerProcessor(db, {
      appClient: new MockAppClient(),
      operationRegistry,
      processReactionRegistry: createFixtureProcessReactionRegistry(
        createProcessReactionRegistry(),
      ),
    });

    await processor.processPending();
    const second = insertTrigger('origin', event, {
      data: {
        id: 401,
        email: 'second@example.com',
        updatedAt: '2026-11-30T06:00:00.000Z',
      },
    });
    await processor.processPending();
    const stale = insertTrigger('origin', event, {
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
    registerAdapter('origin', event, {
      name: `${event}-adapter`,
      targetSystem: 'destination',
      prepare(trigger) {
        return trigger.payload;
      },
      transform() {
        return {
          operation: 'destination.updateProfile',
          targetId: 'destination-402',
          payload: { email: 'webhook@example.com' },
          desireIntent: {
            entityId: 'entity-profile',
            internalId: 'profile-402',
            sourceSystem: 'origin',
            sourceExternalId: '402',
          },
        };
      },
    });
    executeSyncPersistenceTestCommand(db.sync, {
      kind: 'RECORD_DESIRE_OBSERVATION',
      observation: {
        entityId: 'entity-profile',
        internalId: 'profile-402',
        sourceSystemId: 'origin',
        sourceExternalId: '402',
        targetSystemId: 'destination',
        observedAt: '2026-11-30T06:00:00.000Z',
        completeSnapshot: true,
        desiredSignature: JSON.stringify({
          email: 'snapshot@example.com',
        }),
      },
    });
    const transactionId = insertTrigger('origin', event, {
      data: { id: 402, email: 'webhook@example.com' },
    });

    await new TriggerProcessor(db, {
      appClient: new MockAppClient(),
      operationRegistry,
      processReactionRegistry: createFixtureProcessReactionRegistry(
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
    expect(executeSyncPersistenceTestCommand(db.sync, {
      kind: 'RECORD_DESIRE_OBSERVATION',
      observation: {
        entityId: 'entity-profile',
        internalId: 'profile-409',
        sourceSystemId: 'origin',
        sourceExternalId: '409',
        targetSystemId: 'destination',
        sourceVersion: { kind: 'integer', value: '5' },
        observedAt: '2026-11-29T06:00:00.000Z',
        completeSnapshot: false,
        desiredSignature: 'integer-version',
      },
    }).desireObservation.accepted).toBe(true);

    expect(executeSyncPersistenceTestCommand(db.sync, {
      kind: 'RECORD_DESIRE_OBSERVATION',
      observation: {
        entityId: 'entity-profile',
        internalId: 'profile-409',
        sourceSystemId: 'origin',
        sourceExternalId: '409',
        targetSystemId: 'destination',
        sourceVersion: {
          kind: 'timestamp',
          value: '2026-11-30T06:00:00.000Z',
        },
        observedAt: '2026-11-30T06:00:00.000Z',
        completeSnapshot: false,
        desiredSignature: 'timestamp-version',
      },
    }).desireObservation).toEqual({
      accepted: false,
      generation: 1,
      superseded: false,
    });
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
    registerAdapter('origin', event, {
      name: `${event}-batch`,
      targetSystem: 'destination',
      prepare(trigger) {
        return trigger.payload;
      },
      transform() {
        const desireIntent = {
          entityId: 'entity-profile',
          internalId: 'profile-403',
          sourceSystem: 'origin',
          sourceExternalId: '403',
          sourceVersion: {
            kind: 'timestamp',
            value: '2026-11-30T06:00:00.000Z',
          },
        };
        return [
          {
            operation: 'destination.updateProfile',
            targetId: 'destination-403',
            payload: { email: 'new@example.com' },
            desireIntent,
          },
          {
            operation: 'destination.updateProfile',
            targetId: 'destination-403',
            payload: { department: 'Research' },
            desireIntent,
          },
        ];
      },
    });
    const transactionId = insertTrigger('origin', event, {
      data: { id: 403, email: 'new@example.com', department: 'Research' },
    });

    await new TriggerProcessor(db, {
      appClient: new MockAppClient(),
      operationRegistry,
      processReactionRegistry: createFixtureProcessReactionRegistry(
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
      name: 'destination-batch',
      targetSystem: 'destination',
      async prepare(trigger) {
        return trigger.payload;
      },
      transform() {
        return [
          {
            operation: 'destination.createProfile',
            payload: {
              recordKey: 'profile-1',
              firstName: 'Avery',
              lastName: 'Stone',
              email: 'avery@example.test',
            },
          },
          {
            operation: 'destination.updateProfile',
            targetId: 'destination-2',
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
      processReactionRegistry: createFixtureProcessReactionRegistry(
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
        operation: 'destination.createProfile',
        target_id: null,
      },
      {
        action_index: 1,
        operation: 'destination.updateProfile',
        target_id: 'destination-2',
      },
    ]);
  });

  it('uses only the injected Process Reaction registry', async () => {
    const system = uniqueSystem();
    const processReactionRegistry = new ProcessReactionRegistry();
    processReactionRegistry.register({
      sourceSystem: system,
      event: 'created',
    }, adapter('destination'));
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
      target_system: 'destination',
      operation: 'destination.createProfile',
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
      targetSystem: 'destination',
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
      processReactionRegistry: createFixtureProcessReactionRegistry(
        createProcessReactionRegistry(),
      ),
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

  it('persists a valid registered non-Profile operation', async () => {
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
      targetSystem: 'destination',
      async prepare() {
        return {};
      },
      transform() {
        return {
          operation: 'host.provisionMember',
          targetId: 'destination-member-42',
          payload: { memberId: 'member-42' },
        };
      },
    });
    const id = insertTrigger(system, 'created');

    await new TriggerProcessor(db, {
      appClient: new MockAppClient(),
      operationRegistry,
      processReactionRegistry: createFixtureProcessReactionRegistry(
        createProcessReactionRegistry(),
      ),
    }).processPending();

    expect(db.prepare(`
      SELECT operation, target_id, transformed_payload, status
      FROM actions
      WHERE transaction_id = ?
    `).get(id)).toEqual({
      operation: 'host.provisionMember',
      target_id: 'destination-member-42',
      transformed_payload: '{"memberId":"member-42"}',
      status: 'PENDING',
    });
  });

  it('rejects a target identifier on legacy createProfile output', async () => {
    const system = uniqueSystem();
    registerAdapter(system, 'created', {
      name: 'invalid-create-target',
      targetSystem: 'destination',
      async prepare() {
        return {};
      },
      transform() {
        return {
          operation: 'destination.createProfile',
          targetId: 'unexpected-target',
          payload: {
            recordKey: 'profile-1',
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
      processReactionRegistry: createFixtureProcessReactionRegistry(
        createProcessReactionRegistry(),
      ),
    }).processPending();

    expect(db.prepare('SELECT status FROM triggers WHERE id = ?').get(id))
      .toEqual({ status: 'failed' });
    expect(db.prepare('SELECT COUNT(*) AS count FROM actions WHERE transaction_id = ?')
      .get(id)).toEqual({ count: 0 });
  });

  it('does not commit a partial Action set when one Adapter fails', async () => {
    const system = uniqueSystem();
    registerAdapter(system, 'created', adapter('a-destination'));
    registerAdapter(system, 'created', {
      name: 'broken',
      targetSystem: 'b-payroll',
      async prepare() {
        throw new Error('temporarily unavailable');
      },
      transform() {
        return { operation: 'destination.createProfile', payload: {} };
      },
    });
    const id = insertTrigger(system, 'created');

    await new TriggerProcessor(db, {
      appClient: new MockAppClient(),
      operationRegistry,
      processReactionRegistry: createFixtureProcessReactionRegistry(
        createProcessReactionRegistry(),
      ),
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
    const id = insertTrigger('origin', 'record-created', {
      data: {
        id: 42,
        recordKey: 'profile-42',
        firstName: 'Avery',
        lastName: 'Stone',
        email: 'avery@example.test',
      },
    });

    const brokenLogger = new TARLogger();
    brokenLogger.completeTriggerProcessing = () => {
      throw new Error('Action persistence unavailable');
    };

    await new TriggerProcessor(db, {
      appClient: new AppDatabaseClient(db),
      operationRegistry,
      processReactionRegistry: createFixtureProcessReactionRegistry(
        createProcessReactionRegistry(),
      ),
      tarLogger: brokenLogger,
      entityPersistence: fixtureEntityPersistence,
    }).processPending();

    expect(db.prepare('SELECT COUNT(*) AS count FROM identities').get())
      .toEqual({ count: 0 });
    expect(db.prepare('SELECT COUNT(*) AS count FROM profiles').get())
      .toEqual({ count: 0 });
    expect(db.prepare(`
      SELECT COUNT(*) AS count
      FROM mappings
      WHERE entity_id = 'entity-profile' AND external_id = '42'
    `).get()).toEqual({ count: 0 });
    expect(db.prepare('SELECT COUNT(*) AS count FROM actions').get())
      .toEqual({ count: 0 });

    await new TriggerProcessor(db, {
      appClient: new AppDatabaseClient(db),
      operationRegistry,
      processReactionRegistry: createFixtureProcessReactionRegistry(
        createProcessReactionRegistry(),
      ),
      entityPersistence: fixtureEntityPersistence,
    }).processPending();

    expect(db.prepare('SELECT COUNT(*) AS count FROM identities').get())
      .toEqual({ count: 1 });
    expect(db.prepare('SELECT COUNT(*) AS count FROM profiles').get())
      .toEqual({ count: 1 });
    expect(db.prepare(`
      SELECT internal_id, external_id
      FROM mappings
      WHERE entity_id = 'entity-profile'
        AND system_id = 'system-origin'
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
      VALUES ('system-origin', 'Origin', 'postgres')
    `).run();
    db.prepare(`
      INSERT OR IGNORE INTO entities (id, name, zod_schema)
      VALUES ('entity-profile', 'Profile', '{}')
    `).run();
    const materialize = vi.fn(() => ({
      internalId: 'host-profile-42',
    }));
    const entityPersistence = createEntityPersistenceContribution({
      mappingSystemIds: {
        origin: 'system-origin',
      },
      materializers: [{
        name: 'HostProfileMaterializer',
        entity: 'Profile',
        entityId: 'entity-profile',
        materialize,
      }],
    });
    const id = insertTrigger('origin', 'record-created', {
      data: {
        id: 42,
        recordKey: 'profile-42',
        firstName: 'Avery',
        lastName: 'Stone',
        email: 'avery@example.test',
      },
    });

    await new TriggerProcessor(db, {
      appClient: new AppDatabaseClient(db),
      operationRegistry,
      processReactionRegistry: createFixtureProcessReactionRegistry(
        createProcessReactionRegistry(),
      ),
      entityPersistence,
    }).processPending();

    expect(materialize).toHaveBeenCalledOnce();
    expect(materialize).toHaveBeenCalledWith(
      expect.objectContaining({
        entityId: 'entity-profile',
        sourceExternalId: '42',
      }),
      expect.objectContaining({
        database: db,
      }),
    );
    expect(db.prepare(`
      SELECT internal_id, external_id
      FROM mappings
      WHERE entity_id = 'entity-profile'
        AND system_id = 'system-origin'
    `).get()).toEqual({
      internal_id: 'host-profile-42',
      external_id: '42',
    });
    expect(db.prepare('SELECT COUNT(*) AS count FROM identities').get())
      .toEqual({ count: 0 });
    expect(db.prepare('SELECT COUNT(*) AS count FROM actions WHERE transaction_id = ?')
      .get(id)).toEqual({ count: 1 });
  });

  it('retries the complete Trigger stage without duplicating Actions', async () => {
    const system = uniqueSystem();
    registerAdapter(system, 'created', {
      name: 'eventually-ready',
      targetSystem: 'destination',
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
          operation: 'destination.createProfile',
          payload: {
            recordKey: 'profile-1',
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
      processReactionRegistry: createFixtureProcessReactionRegistry(
        createProcessReactionRegistry(),
      ),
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
      targetSystem: 'destination',
      async prepare() {
        throw new AppClientError(
          'resolveMapping',
          'MAPPING_NOT_FOUND',
          new Error('required target mapping is missing'),
        );
      },
      transform() {
        return { operation: 'destination.createProfile', payload: {} };
      },
    });
    const invalid = insertTrigger(terminal, 'created');

    const transform = uniqueSystem();
    registerAdapter(transform, 'created', {
      name: 'transform-fails',
      targetSystem: 'destination',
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
      processReactionRegistry: createFixtureProcessReactionRegistry(
        createProcessReactionRegistry(),
      ),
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
      targetSystem: 'destination',
      async prepare() {
        throw new Error('database unavailable');
      },
      transform() {
        return { operation: 'destination.createProfile', payload: {} };
      },
    });
    const id = insertTrigger(system, 'created');
    const processor = new TriggerProcessor(db, {
      appClient: new MockAppClient(),
      operationRegistry,
      processReactionRegistry: createFixtureProcessReactionRegistry(
        createProcessReactionRegistry(),
      ),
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
      processReactionRegistry: createFixtureProcessReactionRegistry(
        createProcessReactionRegistry(),
      ),
    }).processPending();

    expect(db.prepare('SELECT status FROM triggers WHERE id = ?').get(id))
      .toEqual({ status: 'processed' });
    expect(db.prepare('SELECT COUNT(*) AS count FROM actions').get())
      .toEqual({ count: 0 });
  });

  it('continues the batch after invalid Trigger JSON and records it terminally failed', async () => {
    const system = uniqueSystem();
    registerAdapter(system, 'created', adapter('destination'));
    const bad = insertTrigger(system, 'created', undefined, 'not-json');
    const good = insertTrigger(system, 'created');

    const processed = await new TriggerProcessor(db, {
      appClient: new MockAppClient(),
      operationRegistry,
      processReactionRegistry: createFixtureProcessReactionRegistry(
        createProcessReactionRegistry(),
      ),
    }).processPending();

    expect(processed).toBe(1);
    expect(db.prepare('SELECT status FROM triggers WHERE id = ?').get(bad))
      .toEqual({ status: 'failed' });
    expect(db.prepare('SELECT status FROM triggers WHERE id = ?').get(good))
      .toEqual({ status: 'processed' });
  });

  it('reclaims stale processing claims but leaves fresh claims alone', async () => {
    const system = uniqueSystem();
    registerAdapter(system, 'created', adapter('destination'));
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
      processReactionRegistry: createFixtureProcessReactionRegistry(
        createProcessReactionRegistry(),
      ),
    }).processPending()).toBe(1);
    expect(db.prepare('SELECT status FROM triggers WHERE id = ?').get(stale))
      .toEqual({ status: 'processed' });
    expect(db.prepare('SELECT status FROM triggers WHERE id = ?').get(fresh))
      .toEqual({ status: 'processing' });
  });
});
