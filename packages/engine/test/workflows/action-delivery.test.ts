// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'crypto';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import {
  createDatabaseAdapter,
} from '@niceandjunky/bridgekit-baseline';
import { ActionOperationRegistry } from '../../src/contracts/action-operation.js';
import {
  initializeDatabase,
  type DatabaseConnection,
} from '../../src/persistence/database.js';
import {
  ActionDeliveryDriverRegistry,
  createActionDeliveryDriverRegistry,
} from '../../src/contracts/action-delivery-driver.js';
import {
  fixtureDriverContributions as destinationActionDeliveryDriverContributions,
  FixtureApiDriver,
} from '../support/fixture-drivers.js';
import {
  createFixtureActionOperationRegistry,
  getFixtureRegistry,
} from '../support/fixture-contracts.js';
import {
  AppDatabaseClient,
  AppClientError,
  MockAppClient,
  type AppClient,
} from '../../src/workflows/app-client.js';
import {
  ActionDelivery,
  DeliveryError,
  type DeliveryRequest,
} from '../../src/workflows/action-delivery.js';
import {
  persistActionSet,
} from '../../src/persistence/engine-tar.js';
import type {
  DesireActionIdentity,
  DesireObservation,
} from '../../src/contracts/desire-generation.js';
import {
  fixtureEntityPersistence,
} from '../support/fixture-persistence.js';
import {
  runEntityPersistenceMigrations,
} from '../../src/contracts/entity-persistence.js';
import {
  activateFixtureBootstrap,
  createFixtureBootstrapActivationContribution,
  runFixtureBootstrap,
} from '../support/fixture-bootstrap.js';
import {
  createOwnedResourceTracker,
} from '../support/owned-resource-tracker.js';

function createControlledClock(
  initial = '2026-12-23T12:00:00.000Z',
) {
  let time = new Date(initial);
  return {
    now: () => time,
    set(value: string) {
      time = new Date(value);
    },
  };
}

describe('ActionDelivery', () => {
  let db: DatabaseConnection;
  let operationRegistry: ActionOperationRegistry;

  beforeEach(() => {
    db = initializeDatabase(
      ':memory:',
      getFixtureRegistry(),
      fixtureEntityPersistence,
      (database) => ({
        bootstrapActivation:
          createFixtureBootstrapActivationContribution(database),
      }),
    );
    runEntityPersistenceMigrations(
      db,
      fixtureEntityPersistence,
      getFixtureRegistry(),
    );
    operationRegistry = createFixtureActionOperationRegistry();
  });

  afterEach(() => {
    db.close();
  });

  function recordDesireObservation(observation: DesireObservation) {
    return db.sync.observeDesire(observation).desireObservation;
  }

  function linkActionToDesire(identity: DesireActionIdentity) {
    db.prepare(`
      UPDATE actions
      SET
        desire_entity_id = ?,
        desire_internal_id = ?,
        desire_source_system_id = ?,
        desire_source_external_id = ?,
        desire_target_system_id = ?,
        desire_generation = ?
      WHERE transaction_id = ? AND action_index = ?
    `).run(
      identity.entityId,
      identity.internalId,
      identity.sourceSystemId,
      identity.sourceExternalId,
      identity.targetSystemId,
      identity.generation,
      identity.transactionId,
      identity.actionIndex,
    );
  }

  function addAction(
    options: {
      targetSystem?: string;
      operation?: string;
      targetId?: string;
      payload?: unknown;
      mappingIntent?: {
        entityId: string;
        internalId: string;
        targetSystem: string;
        externalId?: string;
        sourceSystem?: string;
        sourceExternalId?: string;
      };
      transactionId?: string;
    } = {},
  ): string {
    const transactionId = options.transactionId ?? randomUUID();
    db.tar.logTrigger(
      transactionId,
      'origin',
      'created',
      transactionId,
      {},
    );
    db.tar.logAction(
      transactionId,
      0,
      options.targetSystem ?? 'destination',
      options.payload ?? {
        recordKey: 'profile-1',
        firstName: 'Avery',
        lastName: 'Stone',
        email: 'avery@example.test',
      },
      options.operation ?? 'destination.createProfile',
      options.targetId,
      options.mappingIntent,
    );
    db.tar.updateTriggerStatus(transactionId, 'processed');
    return transactionId;
  }

  it('delivers one durable Action once and records its current and historical Result', async () => {
    const transactionId = addAction();
    const calls: DeliveryRequest[] = [];

    const delivered = await new ActionDelivery(db, {
      appClient: new MockAppClient(),
      operationRegistry,
      deliver: async (request) => {
        calls.push(request);
        return {
          status: 'success',
          transportMetadata: {
            httpStatus: 201,
            body: { id: 'destination-1' },
          },
        };
      },
    }).processPending();

    expect(delivered).toBe(1);
    expect(calls).toHaveLength(1);
    expect(db.prepare(`
      SELECT status, delivery_attempts, operation
      FROM actions
      WHERE transaction_id = ?
    `).get(transactionId)).toEqual({
      status: 'SUCCESS',
      delivery_attempts: 1,
      operation: 'destination.createProfile',
    });
    expect(db.prepare(`
      SELECT status, http_status
      FROM results
      WHERE transaction_id = ?
    `).get(transactionId)).toEqual({
      status: 'SUCCESS',
      http_status: 201,
    });
    expect(db.prepare(`
      SELECT attempt_number, status, ambiguous
      FROM action_delivery_attempts
    `).all()).toEqual([
      { attempt_number: 1, status: 'SUCCESS', ambiguous: 0 },
    ]);
    expect(db.prepare(`
      SELECT status
      FROM triggers
      WHERE id = ?
    `).get(transactionId)).toEqual({ status: 'processed' });
  });

  it('settles an ambiguous older generation before delivering its correction', async () => {
    const oldTransactionId = addAction({
      operation: 'destination.updateProfile',
      targetId: 'destination-501',
      payload: { email: 'old@example.com' },
    });
    const observedAt = '2026-11-29T06:00:00.000Z';
    recordDesireObservation({
      entityId: 'entity-profile',
      internalId: 'profile-501',
      sourceSystemId: 'system-origin',
      sourceExternalId: '501',
      targetSystemId: 'system-destination',
      sourceVersion: { kind: 'timestamp', value: observedAt },
      observedAt,
      completeSnapshot: false,
      desiredSignature: 'old',
    });
    linkActionToDesire({
      transactionId: oldTransactionId,
      actionIndex: 0,
      entityId: 'entity-profile',
      internalId: 'profile-501',
      sourceSystemId: 'system-origin',
      sourceExternalId: '501',
      targetSystemId: 'system-destination',
      generation: 1,
    });

    let releaseOldDelivery: (() => void) | undefined;
    let markOldDeliveryStarted: (() => void) | undefined;
    const oldDeliveryStarted = new Promise<void>((resolve) => {
      markOldDeliveryStarted = resolve;
    });
    const holdOldDelivery = new Promise<void>((resolve) => {
      releaseOldDelivery = resolve;
    });
    const delivered: DeliveryRequest[] = [];
    const clock = createControlledClock();
    const delivery = new ActionDelivery(db, {
      appClient: new MockAppClient(),
      operationRegistry,
      now: clock.now,
      deliver: async (request) => {
        delivered.push(request);
        if (delivered.length === 1) {
          markOldDeliveryStarted?.();
          await holdOldDelivery;
          throw new Error('destination may have committed');
        }
        return { status: 'success' };
      },
    });

    const firstPass = delivery.processPending();
    await oldDeliveryStarted;
    const correctedAt = '2026-11-30T06:00:00.000Z';
    recordDesireObservation({
      entityId: 'entity-profile',
      internalId: 'profile-501',
      sourceSystemId: 'system-origin',
      sourceExternalId: '501',
      targetSystemId: 'system-destination',
      sourceVersion: { kind: 'timestamp', value: correctedAt },
      observedAt: correctedAt,
      completeSnapshot: false,
      desiredSignature: 'corrected',
    });
    const correctedTransactionId = addAction({
      operation: 'destination.updateProfile',
      targetId: 'destination-501',
      payload: { email: 'corrected@example.com' },
    });
    linkActionToDesire({
      transactionId: correctedTransactionId,
      actionIndex: 0,
      entityId: 'entity-profile',
      internalId: 'profile-501',
      sourceSystemId: 'system-origin',
      sourceExternalId: '501',
      targetSystemId: 'system-destination',
      generation: 2,
    });
    releaseOldDelivery?.();
    await firstPass;

    expect(db.prepare(`
      SELECT transaction_id, status
      FROM actions
      ORDER BY created_at
    `).all()).toEqual([
      { transaction_id: oldTransactionId, status: 'PENDING' },
      { transaction_id: correctedTransactionId, status: 'PENDING' },
    ]);

    clock.set('2026-12-24T12:00:00.000Z');
    await delivery.processPending();
    await delivery.processPending();

    expect(delivered.map(({ payload }) => payload)).toEqual([
      { email: 'old@example.com' },
      { email: 'old@example.com' },
      { email: 'corrected@example.com' },
    ]);
    expect(db.prepare(`
      SELECT status, ambiguous
      FROM action_delivery_attempts
      WHERE action_id = (
        SELECT id FROM actions WHERE transaction_id = ?
      )
      ORDER BY attempt_number
    `).all(oldTransactionId)).toEqual([
      { status: 'RETRY_PENDING', ambiguous: 1 },
      { status: 'SUCCESS', ambiguous: 0 },
    ]);
    expect(db.prepare(`
      SELECT status
      FROM actions
      WHERE transaction_id = ?
    `).get(correctedTransactionId)).toEqual({ status: 'SUCCESS' });
  });

  it('settles interrupted mapping persistence before its correction', async () => {
    const oldTransactionId = addAction({
      mappingIntent: {
        entityId: 'entity-profile',
        internalId: 'profile-504',
        targetSystem: 'destination',
      },
    });
    const identity = {
      entityId: 'entity-profile',
      internalId: 'profile-504',
      sourceSystemId: 'system-origin',
      sourceExternalId: '504',
      targetSystemId: 'system-destination',
      observedAt: '2026-11-29T06:00:00.000Z',
      completeSnapshot: false,
      desiredSignature: 'old',
      sourceVersion: {
        kind: 'timestamp' as const,
        value: '2026-11-29T06:00:00.000Z',
      },
    };
    recordDesireObservation(identity);
    linkActionToDesire({
      transactionId: oldTransactionId,
      actionIndex: 0,
      entityId: identity.entityId,
      internalId: identity.internalId,
      sourceSystemId: identity.sourceSystemId,
      sourceExternalId: identity.sourceExternalId,
      targetSystemId: identity.targetSystemId,
      generation: 1,
    });
    db.prepare(`
      UPDATE actions
      SET
        status = 'PROCESSING',
        delivery_phase = 'MAPPING_PERSISTENCE',
        delivery_started_at = '2000-01-01 00:00:00',
        delivery_attempts = 1,
        delivery_external_id = 'destination-504'
      WHERE transaction_id = ?
    `).run(oldTransactionId);
    recordDesireObservation({
      ...identity,
      observedAt: '2026-11-30T06:00:00.000Z',
      sourceVersion: {
        kind: 'timestamp',
        value: '2026-11-30T06:00:00.000Z',
      },
      desiredSignature: 'corrected',
    });
    const correctedTransactionId = addAction();
    linkActionToDesire({
      transactionId: correctedTransactionId,
      actionIndex: 0,
      entityId: identity.entityId,
      internalId: identity.internalId,
      sourceSystemId: identity.sourceSystemId,
      sourceExternalId: identity.sourceExternalId,
      targetSystemId: identity.targetSystemId,
      generation: 2,
    });
    let deliveries = 0;
    const clock = createControlledClock();
    const delivery = new ActionDelivery(db, {
      appClient: new MockAppClient(),
      operationRegistry,
      now: clock.now,
      deliver: async () => {
        deliveries += 1;
        return { status: 'success' };
      },
    });

    await delivery.processPending();
    clock.set('2026-12-24T12:00:00.000Z');
    await delivery.processPending();
    await delivery.processPending();

    expect(deliveries).toBe(1);
    expect(db.prepare(`
      SELECT transaction_id, status
      FROM actions
      ORDER BY created_at
    `).all()).toEqual([
      { transaction_id: oldTransactionId, status: 'SUCCESS' },
      { transaction_id: correctedTransactionId, status: 'SUCCESS' },
    ]);
  });

  it('never delivers an Action already superseded by a newer generation', async () => {
    const transactionId = addAction();
    const oldObservation = {
      entityId: 'entity-profile',
      internalId: 'profile-502',
      sourceSystemId: 'system-origin',
      sourceExternalId: '502',
      targetSystemId: 'system-destination',
      sourceVersion: {
        kind: 'timestamp' as const,
        value: '2026-11-29T06:00:00.000Z',
      },
      observedAt: '2026-11-29T06:00:00.000Z',
      completeSnapshot: false,
      desiredSignature: 'old',
    };
    recordDesireObservation(oldObservation);
    linkActionToDesire({
      transactionId,
      actionIndex: 0,
      entityId: 'entity-profile',
      internalId: 'profile-502',
      sourceSystemId: 'system-origin',
      sourceExternalId: '502',
      targetSystemId: 'system-destination',
      generation: 1,
    });
    recordDesireObservation({
      ...oldObservation,
      sourceVersion: {
        kind: 'timestamp',
        value: '2026-11-30T06:00:00.000Z',
      },
      observedAt: '2026-11-30T06:00:00.000Z',
      desiredSignature: 'new',
    });
    let deliveries = 0;

    await new ActionDelivery(db, {
      appClient: new MockAppClient(),
      operationRegistry,
      deliver: async () => {
        deliveries += 1;
        return { status: 'success' };
      },
    }).processPending();

    expect(deliveries).toBe(0);
    expect(db.prepare(`
      SELECT status, transformed_payload
      FROM actions
      WHERE transaction_id = ?
    `).get(transactionId)).toEqual({
      status: 'SUPERSEDED',
      transformed_payload: JSON.stringify({
        recordKey: 'profile-1',
        firstName: 'Avery',
        lastName: 'Stone',
        email: 'avery@example.test',
      }),
    });
    expect(db.prepare('SELECT COUNT(*) AS count FROM results').get())
      .toEqual({ count: 0 });
  });

  it('terminally rejects an invalid registered Driver input', async () => {
    const operationRegistry = new ActionOperationRegistry().register({
      operation: 'host.provisionMember',
      processOutputSchema: z.toJSONSchema(z.object({
        operation: z.literal('host.provisionMember'),
      })),
      driverInputSchema: z.toJSONSchema(z.object({
        targetSystem: z.string().min(1),
        operation: z.literal('host.provisionMember'),
        payload: z.object({ memberId: z.string().min(1) }),
        idempotencyKey: z.string().min(1),
      })),
    });
    const transactionId = addAction({
      operation: 'host.provisionMember',
      payload: { memberId: 42 },
    });

    await new ActionDelivery(db, {
      appClient: new MockAppClient(),
      operationRegistry,
      deliver: async () => {
        return {
          status: 'success',
          transportMetadata: { httpStatus: 200, body: { ok: true } },
        };
      },
    }).processPending();

    expect(db.prepare(`
      SELECT status, message
      FROM action_delivery_attempts
      WHERE action_id = (
        SELECT id FROM actions WHERE transaction_id = ?
      )
    `).get(transactionId)).toEqual({
      status: 'FAILED',
      message: expect.stringContaining('CONTRACT: INVALID_DRIVER_INPUT'),
    });
    expect(db.prepare('SELECT status FROM actions WHERE transaction_id = ?')
      .get(transactionId)).toEqual({ status: 'FAILED' });
  });

  it('terminally rejects an unregistered durable operation', async () => {
    const transactionId = addAction({
      operation: 'host.unregistered',
      payload: {},
    });

    await new ActionDelivery(db, {
      appClient: new MockAppClient(),
      operationRegistry: new ActionOperationRegistry(),
      deliver: async () => {
        throw new Error('unregistered operations must not reach delivery');
      },
    }).processPending();

    expect(db.prepare(`
      SELECT status, message
      FROM action_delivery_attempts
      WHERE action_id = (
        SELECT id FROM actions WHERE transaction_id = ?
      )
    `).get(transactionId)).toEqual({
      status: 'FAILED',
      message: 'CONTRACT: UNREGISTERED_OPERATION: host.unregistered',
    });
  });

  it('delivers a valid registered non-Profile operation', async () => {
    const operationRegistry = new ActionOperationRegistry().register({
      operation: 'host.provisionMember',
      processOutputSchema: z.toJSONSchema(z.object({
        operation: z.literal('host.provisionMember'),
      })),
      driverInputSchema: z.toJSONSchema(z.object({
        targetSystem: z.literal('destination'),
        operation: z.literal('host.provisionMember'),
        payload: z.object({ memberId: z.string().min(1) }),
        idempotencyKey: z.string().min(1),
      })),
    });
    const transactionId = addAction({
      operation: 'host.provisionMember',
      payload: { memberId: 'member-42' },
    });
    let deliveredPayload: unknown;

    await new ActionDelivery(db, {
      appClient: new MockAppClient(),
      operationRegistry,
      deliver: async (request) => {
        deliveredPayload = request.payload;
        return {
          status: 'success',
          transportMetadata: { httpStatus: 200, body: { ok: true } },
        };
      },
    }).processPending();

    expect(deliveredPayload).toEqual({ memberId: 'member-42' });
    expect(db.prepare('SELECT status FROM actions WHERE transaction_id = ?')
      .get(transactionId)).toEqual({ status: 'SUCCESS' });
  });

  it('selects a driver by destination System and Connection Type', async () => {
    const transactionId = addAction();
    const apiRequests: DeliveryRequest[] = [];
    const sqliteRequests: DeliveryRequest[] = [];
    const drivers = new ActionDeliveryDriverRegistry()
      .register('destination', 'api', {
        async deliver(request) {
          apiRequests.push(request);
          return { status: 'success' };
        },
      })
      .register('destination', 'sqlite', {
        async deliver(request) {
          sqliteRequests.push(request);
          return { status: 'success' };
        },
      });

    await new ActionDelivery(db, {
      appClient: new MockAppClient(),
      operationRegistry,
      connectionTypes: { destination: 'api' },
      driverRegistry: drivers,
      mockOutbound: false,
    }).processPending();

    expect(apiRequests).toHaveLength(1);
    expect(sqliteRequests).toEqual([]);
    expect(db.prepare('SELECT status FROM actions WHERE transaction_id = ?')
      .get(transactionId)).toEqual({ status: 'SUCCESS' });
  });

  it('registers the Destination SQLite driver from the System Connection', async () => {
    const directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'bridgekit-action-delivery-'),
    );
    const connectionString = path.join(directory, 'destination.db');
    const ownedResources = createOwnedResourceTracker();
    let destinationDb: Database.Database | undefined;
    let databaseSession:
      Awaited<ReturnType<typeof createDatabaseAdapter>> | undefined;
    let resultDb: Database.Database | undefined;

    try {
      destinationDb = ownedResources.own(new Database(connectionString));
      destinationDb.exec(`
        CREATE TABLE profiles (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          recordKey TEXT NOT NULL UNIQUE,
          firstName TEXT NOT NULL,
          lastName TEXT NOT NULL,
          email TEXT NOT NULL UNIQUE,
          department TEXT,
          startDate TEXT,
          managerId TEXT,
          active INTEGER NOT NULL DEFAULT 1
        )
      `);
      destinationDb.close();
      const transactionId = addAction({
        payload: {
          recordKey: 'profile-1',
          firstName: 'Avery',
          lastName: 'Stone',
          email: 'avery@example.test',
        },
      });
      databaseSession = ownedResources.own(await createDatabaseAdapter({
        type: 'sqlite',
        connectionString,
      }));
      await new ActionDelivery(db, {
        appClient: new MockAppClient(),
        operationRegistry,
        connectionTypes: { destination: 'sqlite' },
        driverRegistry: createActionDeliveryDriverRegistry(
          destinationActionDeliveryDriverContributions,
          {
            destination: {
              type: 'sqlite',
              connectionString,
            },
          },
          false,
          { destination: databaseSession },
        ),
      }).processPending();

      resultDb = ownedResources.own(new Database(connectionString));
      const destinationResult = resultDb
        .prepare('SELECT id, recordKey FROM profiles')
        .get();
      expect(destinationResult).toEqual({ id: 1, recordKey: 'profile-1' });
      expect(db.prepare(`
        SELECT status, message
        FROM action_delivery_attempts
        WHERE action_id = (
          SELECT id FROM actions WHERE transaction_id = ?
        )
      `).get(transactionId)).toEqual({
        status: 'SUCCESS',
        message: null,
      });
    } finally {
      try {
        await ownedResources.closeAll();
      } finally {
        fs.rmSync(directory, { recursive: true, force: true });
      }
    }
  });

  it('treats destination 4xx as terminal and 5xx as retryable until the Action cap', async () => {
    const terminalId = addAction();
    const retryId = addAction();
    let retryCalls = 0;
    const clock = createControlledClock();
    const delivery = new ActionDelivery(db, {
      appClient: new MockAppClient(),
      operationRegistry,
      maxAttempts: 2,
      now: clock.now,
      deliver: async (request) => {
        if (request.targetSystem === 'invalid') {
          return {
            status: 'terminal_failure',
            message: 'target rejected the Action',
            transportMetadata: {
              httpStatus: 422,
              body: { error: 'invalid' },
            },
          };
        }
        retryCalls += 1;
        return {
          status: 'retryable_failure',
          message: 'target is temporarily unavailable',
          transportMetadata: {
            httpStatus: 503,
            body: { attempt: retryCalls },
          },
        };
      },
    });
    db.prepare('UPDATE actions SET target_system = ? WHERE transaction_id = ?')
      .run('invalid', terminalId);

    await delivery.processPending();
    await delivery.processPending();
    clock.set('2026-12-24T12:00:00.000Z');
    await delivery.processPending();

    expect(db.prepare('SELECT status, delivery_attempts FROM actions WHERE transaction_id = ?')
      .get(terminalId)).toEqual({ status: 'FAILED', delivery_attempts: 1 });
    expect(db.prepare('SELECT status, delivery_attempts FROM actions WHERE transaction_id = ?')
      .get(retryId)).toEqual({ status: 'FAILED', delivery_attempts: 2 });
    expect(retryCalls).toBe(2);
    expect(db.prepare(`
      SELECT status, attempt_number, ambiguous
      FROM action_delivery_attempts
      WHERE action_id = (SELECT id FROM actions WHERE transaction_id = ?)
      ORDER BY attempt_number
    `).all(retryId)).toEqual([
      { status: 'RETRY_PENDING', attempt_number: 1, ambiguous: 0 },
      { status: 'FAILED', attempt_number: 2, ambiguous: 0 },
    ]);
  });

  it('persists an authoritative retry deadline and prevents early claims', async () => {
    const transactionId = addAction();
    const clock = createControlledClock();
    let calls = 0;
    const delivery = new ActionDelivery(db, {
      appClient: new MockAppClient(),
      operationRegistry,
      maxAttempts: 2,
      now: clock.now,
      deliver: async () => {
        calls += 1;
        return calls === 1
          ? {
              status: 'retryable_failure',
              message: 'retry later',
              retryHint: { retryAfterMs: 5_000 },
              transportMetadata: { httpStatus: 429 },
            }
          : {
              status: 'success',
              transportMetadata: { httpStatus: 200 },
            };
      },
    });

    await delivery.processPending();
    expect(db.prepare(`
      SELECT delivery_next_attempt_at
      FROM actions
      WHERE transaction_id = ?
    `).get(transactionId)).toEqual({
      delivery_next_attempt_at: '2026-12-23T12:00:05.000Z',
    });
    expect(db.prepare(`
      SELECT response_payload
      FROM results
      WHERE transaction_id = ?
    `).get(transactionId)).toEqual({
      response_payload: null,
    });
    expect(db.prepare(`
      SELECT retry_hint_ms, delay_source, next_attempt_at
      FROM action_delivery_attempts
    `).get()).toEqual({
      retry_hint_ms: 5000,
      delay_source: 'server',
      next_attempt_at: '2026-12-23T12:00:05.000Z',
    });

    clock.set('2026-12-23T12:00:04.999Z');
    await delivery.processPending();
    expect(calls).toBe(1);

    clock.set('2026-12-23T12:00:05.000Z');
    await delivery.processPending();
    expect(calls).toBe(2);
  });

  it('retries ambiguous outcomes with a stable key and records ambiguity explicitly', async () => {
    const transactionId = addAction();
    const keys: string[] = [];
    let attempt = 0;
    const clock = createControlledClock();

    const delivery = new ActionDelivery(db, {
      appClient: new MockAppClient(),
      operationRegistry,
      now: clock.now,
      deliver: async (request) => {
        keys.push(request.idempotencyKey);
        attempt += 1;
        if (attempt === 1) {
          throw new Error('connection closed after request');
        }
        return {
          status: 'success',
          transportMetadata: { httpStatus: 200, body: { ok: true } },
        };
      },
    });

    await delivery.processPending();
    clock.set('2026-12-24T12:00:00.000Z');
    await delivery.processPending();

    expect(keys).toEqual([
      `${transactionId}#0#action`,
      `${transactionId}#0#action`,
    ]);
    expect(db.prepare(`
      SELECT ambiguous, status
      FROM action_delivery_attempts
      ORDER BY attempt_number
    `).all()).toEqual([
      { ambiguous: 1, status: 'RETRY_PENDING' },
      { ambiguous: 0, status: 'SUCCESS' },
    ]);
  });

  it('does not retry a known pre-send DeliveryError', async () => {
    const transactionId = addAction();

    await new ActionDelivery(db, {
      appClient: new MockAppClient(),
      operationRegistry,
      deliver: async () => {
        throw new DeliveryError('invalid destination contract', false);
      },
    }).processPending();

    expect(db.prepare('SELECT status, delivery_attempts FROM actions WHERE transaction_id = ?')
      .get(transactionId)).toEqual({ status: 'FAILED', delivery_attempts: 1 });
  });

  it('will not redeliver an ambiguous outcome without a stable idempotency key', async () => {
    const transactionId = addAction();
    db.prepare('UPDATE actions SET idempotency_key = NULL WHERE transaction_id = ?')
      .run(transactionId);
    let deliveries = 0;

    await new ActionDelivery(db, {
      appClient: new MockAppClient(),
      operationRegistry,
      deliver: async () => {
        deliveries += 1;
        throw new Error('destination may have committed');
      },
    }).processPending();

    expect(deliveries).toBe(0);
    expect(db.prepare('SELECT status, delivery_attempts FROM actions WHERE transaction_id = ?')
      .get(transactionId)).toEqual({ status: 'FAILED', delivery_attempts: 1 });
    expect(db.prepare('SELECT message, ambiguous FROM action_delivery_attempts')
      .get()).toEqual({
        message: expect.stringContaining('stable idempotency key is required'),
        ambiguous: 0,
      });
  });

  it('records an invalid durable Action payload without external delivery', async () => {
    const transactionId = addAction();
    db.prepare('UPDATE actions SET transformed_payload = ? WHERE transaction_id = ?')
      .run('{invalid', transactionId);
    let deliveries = 0;

    await new ActionDelivery(db, {
      appClient: new MockAppClient(),
      operationRegistry,
      deliver: async () => {
        deliveries += 1;
        return { status: 'success' };
      },
    }).processPending();

    expect(deliveries).toBe(0);
    expect(db.prepare(`
      SELECT status, message
      FROM results
      WHERE transaction_id = ?
    `).get(transactionId)).toEqual({
      status: 'FAILED',
      message: expect.stringContaining('CONTRACT: Action payload is invalid'),
    });
  });

  it('records an abandoned stale claim as ambiguous before later redelivery', async () => {
    const transactionId = addAction();
    db.prepare(`
      UPDATE actions
      SET status = 'PROCESSING',
          delivery_attempts = 1,
          delivery_started_at = '2000-01-01 00:00:00'
      WHERE transaction_id = ?
    `).run(transactionId);
    let deliveries = 0;
    const delivery = new ActionDelivery(db, {
      appClient: new MockAppClient(),
      operationRegistry,
      maxAttempts: 2,
      deliver: async () => {
        deliveries += 1;
        return {
          status: 'success',
          transportMetadata: { httpStatus: 200, body: { ok: true } },
        };
      },
    });

    await expect(delivery.processPending()).resolves.toBe(1);

    expect(deliveries).toBe(0);
    expect(db.prepare('SELECT status FROM actions WHERE transaction_id = ?')
      .get(transactionId)).toEqual({ status: 'PENDING' });
    expect(db.prepare(`
      SELECT attempt_number, status, ambiguous, message
      FROM action_delivery_attempts
    `).get()).toEqual({
      attempt_number: 1,
      status: 'RETRY_PENDING',
      ambiguous: 1,
      message: 'AMBIGUOUS: Action Delivery was interrupted after claiming the Action',
    });

    await expect(delivery.processPending()).resolves.toBe(1);
    expect(deliveries).toBe(1);
  });

  it('uses an explicit worker-local outbound mock setting', async () => {
    const transactionId = addAction();
    const driverRegistry = new ActionDeliveryDriverRegistry().register(
      'destination',
      'api',
      new FixtureApiDriver({
        baseUrl: 'https://destination.example.test/api',
        token: 'secret',
        mockOutbound: true,
      }),
    );

    await new ActionDelivery(db, {
      appClient: new MockAppClient(),
      operationRegistry,
      connectionTypes: { destination: 'api' },
      driverRegistry,
      mockOutbound: true,
    }).processPending();

    expect(db.prepare('SELECT status FROM actions WHERE transaction_id = ?')
      .get(transactionId)).toEqual({ status: 'SUCCESS' });
    expect(db.prepare(`
      SELECT http_status, response_payload
      FROM results
      WHERE transaction_id = ?
    `).get(transactionId)).toEqual({
      http_status: null,
      response_payload: JSON.stringify({
        id: `mock-${transactionId}#0#action`,
        mock: true,
      }),
    });
  });

  it('persists simulated deactivation success after the Action is durable', async () => {
    const transactionId = addAction({
      operation: 'destination.deactivateProfile',
      targetId: 'destination-42',
      payload: {},
    });
    const driverRegistry = new ActionDeliveryDriverRegistry().register(
      'destination',
      'api',
      new FixtureApiDriver({
        baseUrl: 'https://destination.example.test/api',
        token: 'secret',
        mockOutbound: true,
      }),
    );

    await new ActionDelivery(db, {
      appClient: new MockAppClient(),
      operationRegistry,
      connectionTypes: { destination: 'api' },
      driverRegistry,
      mockOutbound: true,
    }).processPending();

    expect(db.prepare(`
      SELECT status, operation
      FROM actions
      WHERE transaction_id = ?
    `).get(transactionId)).toEqual({
      status: 'SUCCESS',
      operation: 'destination.deactivateProfile',
    });
    expect(db.prepare(`
      SELECT http_status, response_payload
      FROM results
      WHERE transaction_id = ?
    `).get(transactionId)).toEqual({
      http_status: null,
      response_payload: JSON.stringify({
        id: 'destination-42',
        mock: true,
      }),
    });
  });

  it('finalizes authoritative Profile absence only after deactivation succeeds', async () => {
    db.close();
    db = initializeDatabase(
      ':memory:',
      getFixtureRegistry(),
      fixtureEntityPersistence,
      (database) => ({
        bootstrapActivation:
          createFixtureBootstrapActivationContribution(database),
      }),
    );
    runEntityPersistenceMigrations(
      db,
      fixtureEntityPersistence,
      getFixtureRegistry(),
    );
    const report = await runFixtureBootstrap({
      appDatabase: db,
      sourceSnapshot: {
        listRecords: () => [{
          id: 42,
          recordKey: 'EMP-42',
          firstName: 'Absent',
          lastName: 'Profile',
          email: 'absent@example.com',
        }],
      },
      targetSnapshot: {
        listRecords: () => [{
          id: 'destination-42',
          recordKey: 'EMP-42',
          firstName: 'Absent',
          lastName: 'Profile',
          email: 'absent@example.com',
        }],
      },
    });
    await activateFixtureBootstrap(db, {
      bootstrapRunId: report.bootstrapRunId,
      expectedSourcePollingRunId: report.sourcePollingRunId,
      expectedTargetPollingRunId: report.targetPollingRunId,
      maximumSnapshotAgeMs: 60_000,
      reviewer: 'release-operator',
      reason: 'Approved mapped profile.',
    });
    const internal = db.prepare(`
      SELECT internal_id FROM mappings
      WHERE system_id = 'system-origin' AND external_id = '42'
    `).get() as { internal_id: string };
    db.prepare(`
      UPDATE desired_projections
      SET source_present = 0
    `).run();
    const transactionId = addAction({
      operation: 'destination.deactivateProfile',
      targetId: 'destination-42',
      payload: {},
      mappingIntent: {
        entityId: 'entity-profile',
        internalId: internal.internal_id,
        targetSystem: 'destination',
        externalId: 'destination-42',
        sourceSystem: 'origin',
        sourceExternalId: '42',
      },
    });

    let attempt = 0;
    const clock = createControlledClock();
    const delivery = new ActionDelivery(db, {
      appClient: new AppDatabaseClient(
        db,
        fixtureEntityPersistence,
      ),
      operationRegistry,
      now: clock.now,
      deliver: async () => {
        if (attempt++ === 0) {
          return {
            status: 'retryable_failure',
            message: 'Destination is temporarily unavailable',
          };
        }
        return {
          status: 'success',
          externalId: 'destination-42',
        };
      },
    });
    await delivery.processPending();

    expect(db.prepare(`
      SELECT state
      FROM mappings
      WHERE entity_id = 'entity-profile'
      ORDER BY system_id
    `).all()).toEqual([
      { state: 'MAPPED' },
      { state: 'MAPPED' },
    ]);
    expect(db.prepare(`
      SELECT deleted_at FROM profiles WHERE id = ?
    `).get(internal.internal_id)).toEqual({ deleted_at: null });

    clock.set('2026-12-24T12:00:00.000Z');
    await delivery.processPending();

    expect(db.prepare(`
      SELECT status FROM actions WHERE transaction_id = ?
    `).get(transactionId)).toEqual({ status: 'SUCCESS' });
    expect(db.prepare(`
      SELECT state
      FROM mappings
      WHERE entity_id = 'entity-profile'
      ORDER BY system_id
    `).all()).toEqual([
      { state: 'ARCHIVED' },
      { state: 'ARCHIVED' },
    ]);
    expect(db.prepare(`
      SELECT deleted_at FROM profiles WHERE id = ?
    `).get(internal.internal_id)).toMatchObject({
      deleted_at: expect.any(String),
    });
    expect(db.prepare(`
      SELECT source_present, delivered_projection, delivered_at
      FROM desired_projections
    `).get()).toMatchObject({
      source_present: 0,
      delivered_projection: null,
      delivered_at: expect.any(String),
    });
  });

  it('persists a successful mapping after delivery without redelivering', async () => {
    const transactionId = addAction({
      mappingIntent: {
        entityId: 'entity-profile',
        internalId: 'profile-1',
        targetSystem: 'destination',
      },
    });
    let mappingAttempts = 0;
    let deliveries = 0;
    const clock = createControlledClock();
    const appClient: AppClient = {
      async resolveMapping() {
        return null;
      },
      async replaceMapping() {
        mappingAttempts += 1;
        if (mappingAttempts === 1) {
          throw new AppClientError(
            'replaceMapping',
            'DATABASE_UNAVAILABLE',
            new Error('database locked'),
          );
        }
      },
      async resolveCanonicalIdentity() {
        return null;
      },
      async archiveMapping() {},
      async archiveMappingByExternalId() {},
    };
    const delivery = new ActionDelivery(db, {
      appClient,
      operationRegistry,
      now: clock.now,
      deliver: async () => {
        deliveries += 1;
        return {
          status: 'success',
          externalId: 'destination-1',
          transportMetadata: {
            httpStatus: 201,
            body: { id: 'destination-1' },
          },
        };
      },
    });

    await delivery.processPending();
    expect(db.prepare('SELECT status, delivery_phase FROM actions WHERE transaction_id = ?')
      .get(transactionId)).toEqual({
        status: 'PENDING',
        delivery_phase: 'MAPPING_PERSISTENCE',
      });
    expect(db.prepare(`
      SELECT response_payload
      FROM results
      WHERE transaction_id = ?
    `).get(transactionId)).toEqual({
      response_payload: null,
    });
    expect(db.prepare(`
      SELECT delivery_response_payload
      FROM actions
      WHERE transaction_id = ?
    `).get(transactionId)).toEqual({
      delivery_response_payload: null,
    });

    clock.set('2026-12-24T12:00:00.000Z');
    await delivery.processPending();

    expect(deliveries).toBe(1);
    expect(mappingAttempts).toBe(2);
    expect(db.prepare('SELECT status FROM actions WHERE transaction_id = ?')
      .get(transactionId)).toEqual({ status: 'SUCCESS' });
  });

  it('persists the Destination ID and Delivered Projection after creation', async () => {
    db.close();
    db = initializeDatabase(
      ':memory:',
      getFixtureRegistry(),
      fixtureEntityPersistence,
      (database) => ({
        bootstrapActivation:
          createFixtureBootstrapActivationContribution(database),
      }),
    );
    runEntityPersistenceMigrations(
      db,
      fixtureEntityPersistence,
      getFixtureRegistry(),
    );
    const report = await runFixtureBootstrap({
      appDatabase: db,
      sourceSnapshot: {
        listRecords: () => [{
          id: 42,
          recordKey: 'EMP-42',
          firstName: 'Ada',
          lastName: 'Lovelace',
          email: 'ada@example.com',
        }],
      },
      targetSnapshot: {
        listRecords: () => [],
      },
      allowEmptySnapshot: true,
    });
    await activateFixtureBootstrap(db, {
      bootstrapRunId: report.bootstrapRunId,
      expectedSourcePollingRunId: report.sourcePollingRunId,
      expectedTargetPollingRunId: report.targetPollingRunId,
      maximumSnapshotAgeMs: 60_000,
      reviewer: 'release-operator',
      reason: 'Approved bootstrap create.',
    });
    expect(db.prepare(`
      SELECT delivery_status FROM sync_bootstrap_runs
      WHERE id = ?
    `).get(report.bootstrapRunId)).toEqual({ delivery_status: 'PENDING' });

    await new ActionDelivery(db, {
      appClient: new AppDatabaseClient(
        db,
        fixtureEntityPersistence,
      ),
      operationRegistry,
      deliver: async () => ({
        status: 'success',
        externalId: 'destination-generated-42',
        transportMetadata: {
          httpStatus: 201,
          body: { id: 'destination-generated-42' },
        },
      }),
    }).processPending();

    expect(db.prepare(`
      SELECT mappings.external_id, delivered.delivered_projection AS projection
      FROM mappings
      INNER JOIN desired_projections AS delivered
        ON delivered.internal_id = mappings.internal_id
       AND delivered.target_system_id = mappings.system_id
      WHERE mappings.system_id = 'system-destination'
        AND mappings.state = 'MAPPED'
    `).get()).toEqual({
      external_id: 'destination-generated-42',
      projection: JSON.stringify({
        recordKey: 'emp-42',
        email: 'ada@example.com',
        firstName: 'Ada',
        lastName: 'Lovelace',
      }),
    });
    expect(db.prepare(`
      SELECT delivery_status, delivery_error
      FROM sync_bootstrap_runs
      WHERE id = ?
    `).get(report.bootstrapRunId)).toEqual({
      delivery_status: 'SUCCESS',
      delivery_error: null,
    });
  });

  it('keeps the prior Delivered Projection when an update fails', async () => {
    db.close();
    db = initializeDatabase(
      ':memory:',
      getFixtureRegistry(),
      fixtureEntityPersistence,
      (database) => ({
        bootstrapActivation:
          createFixtureBootstrapActivationContribution(database),
      }),
    );
    runEntityPersistenceMigrations(
      db,
      fixtureEntityPersistence,
      getFixtureRegistry(),
    );
    const report = await runFixtureBootstrap({
      appDatabase: db,
      sourceSnapshot: {
        listRecords: () => [{
          id: 43,
          recordKey: 'EMP-43',
          firstName: 'Grace',
          lastName: 'Hopper',
          email: 'grace@example.com',
          department: 'Engineering',
        }],
      },
      targetSnapshot: {
        listRecords: () => [{
          id: 'destination-43',
          recordKey: 'EMP-43',
          firstName: 'Grace',
          lastName: 'Hopper',
          email: 'grace@example.com',
          department: 'Operations',
        }],
      },
    });
    await activateFixtureBootstrap(db, {
      bootstrapRunId: report.bootstrapRunId,
      expectedSourcePollingRunId: report.sourcePollingRunId,
      expectedTargetPollingRunId: report.targetPollingRunId,
      maximumSnapshotAgeMs: 60_000,
      reviewer: 'release-operator',
      reason: 'Approved bootstrap update.',
    });

    await new ActionDelivery(db, {
      appClient: new AppDatabaseClient(
        db,
        fixtureEntityPersistence,
      ),
      operationRegistry,
      deliver: async () => ({
        status: 'terminal_failure',
        message: 'Destination rejected the update.',
        transportMetadata: {
          httpStatus: 422,
          body: { error: 'invalid profile' },
        },
      }),
    }).processPending();

    expect(db.prepare(`
      SELECT delivered_projection, delivered_at
      FROM desired_projections
    `).get()).toEqual({
      delivered_projection: JSON.stringify({
        recordKey: 'EMP-43',
        email: 'grace@example.com',
        firstName: 'Grace',
        lastName: 'Hopper',
        department: 'Operations',
      }),
      delivered_at: expect.any(String),
    });
    expect(db.prepare(`
      SELECT status FROM actions
    `).get()).toEqual({ status: 'FAILED' });
    expect(db.prepare(`
      SELECT delivery_status, delivery_error
      FROM sync_bootstrap_runs
      WHERE id = ?
    `).get(report.bootstrapRunId)).toEqual({
      delivery_status: 'FAILED',
      delivery_error: 'DELIVERY: Destination rejected the update.',
    });
  });

  it('keeps Actions independent when one terminally fails', async () => {
    const first = randomUUID();
    const second = randomUUID();
    db.tar.logTrigger(first, 'origin', 'created', first, {});
    db.tar.logTrigger(second, 'origin', 'created', second, {});
    persistActionSet(db.tar, first, [{
      actionIndex: 0,
      targetSystem: 'bad',
      transformedPayload: {
        recordKey: 'profile-1',
        firstName: 'Avery',
        lastName: 'Stone',
        email: 'avery@example.test',
      },
      operation: 'destination.createProfile',
    }]);
    persistActionSet(db.tar, second, [{
      actionIndex: 0,
      targetSystem: 'good',
      transformedPayload: {
        recordKey: 'profile-2',
        firstName: 'Jordan',
        lastName: 'Lee',
        email: 'jordan@example.test',
      },
      operation: 'destination.createProfile',
    }]);
    db.tar.updateTriggerStatus(first, 'processed');
    db.tar.updateTriggerStatus(second, 'processed');

    await new ActionDelivery(db, {
      appClient: new MockAppClient(),
      operationRegistry,
      deliver: async (request) => request.targetSystem === 'bad'
        ? {
            status: 'terminal_failure',
            message: 'target rejected the Action',
            transportMetadata: { httpStatus: 400, body: {} },
          }
        : {
            status: 'success',
            transportMetadata: { httpStatus: 200, body: {} },
          },
    }).processPending();

    expect(db.prepare('SELECT transaction_id, status FROM actions ORDER BY transaction_id')
      .all()).toEqual(expect.arrayContaining([
        { transaction_id: first, status: 'FAILED' },
        { transaction_id: second, status: 'SUCCESS' },
      ]));
    expect(db.prepare('SELECT COUNT(*) AS count FROM triggers WHERE status = ?')
      .get('processed')).toEqual({ count: 2 });
  });

  it('rejects cyclic Action dependencies without persisting a partial set', () => {
    const transactionId = randomUUID();
    db.tar.logTrigger(transactionId, 'origin', 'sync-schedule', transactionId, {});

    expect(() => persistActionSet(db.tar, transactionId, [
      {
        actionIndex: 0,
        targetSystem: 'destination',
        transformedPayload: { recordKey: 'profile-1' },
        operation: 'destination.createProfile',
        dependencyActionIndexes: [1],
      },
      {
        actionIndex: 1,
        targetSystem: 'destination',
        transformedPayload: { recordKey: 'profile-2' },
        operation: 'destination.createProfile',
        dependencyActionIndexes: [0],
      },
    ])).toThrow('Action dependency graph must be acyclic');
    expect(db.prepare(`
      SELECT COUNT(*) AS count FROM actions WHERE transaction_id = ?
    `).get(transactionId)).toEqual({ count: 0 });
  });

  it.each(['retryable', 'ambiguous'] as const)(
    'keeps a dependent blocked while its prerequisite has a %s outcome',
    async (outcome) => {
      const transactionId = randomUUID();
      db.tar.logTrigger(
        transactionId,
        'origin',
        'sync-schedule',
        transactionId,
        {},
      );
      persistActionSet(db.tar, transactionId, [
        {
          actionIndex: 0,
          targetSystem: 'destination',
          transformedPayload: {
            recordKey: 'manager',
            firstName: 'Manager',
            lastName: 'Profile',
            email: 'manager@example.test',
          },
          operation: 'destination.createProfile',
        },
        {
          actionIndex: 1,
          targetSystem: 'destination',
          transformedPayload: {
            recordKey: 'report',
            firstName: 'Report',
            lastName: 'Profile',
            email: 'report@example.test',
          },
          operation: 'destination.createProfile',
          dependencyActionIndexes: [0],
        },
      ]);
      const requests: DeliveryRequest[] = [];
      let prerequisiteAttempts = 0;
      const clock = createControlledClock();
      const delivery = new ActionDelivery(db, {
        appClient: new MockAppClient(),
        operationRegistry,
        now: clock.now,
        deliver: async (request) => {
          requests.push(request);
          if (
            typeof request.payload === 'object' &&
            request.payload !== null &&
            'recordKey' in request.payload &&
            request.payload.recordKey === 'manager' &&
            prerequisiteAttempts++ === 0
          ) {
            if (outcome === 'ambiguous') {
              throw new Error('destination may have committed');
            }
            return {
              status: 'retryable_failure',
              message: 'destination temporarily unavailable',
            };
          }
          return { status: 'success' };
        },
      });

      await delivery.processPending();

      expect(requests.map(({ payload }) => payload)).toHaveLength(1);
      expect(db.prepare(`
        SELECT action_index, status, delivery_attempts
        FROM actions
        WHERE transaction_id = ?
        ORDER BY action_index
      `).all(transactionId)).toEqual([
        { action_index: 0, status: 'PENDING', delivery_attempts: 1 },
        { action_index: 1, status: 'PENDING', delivery_attempts: 0 },
      ]);

      clock.set('2026-12-24T12:00:00.000Z');
      await delivery.processPending();

      expect(requests.map(({ payload }) =>
        typeof payload === 'object' &&
        payload !== null &&
        'recordKey' in payload
          ? payload.recordKey
          : undefined,
      )).toEqual(['manager', 'manager', 'report']);
    },
  );

  it('leaves a dependent pending after a terminal prerequisite failure', async () => {
    const transactionId = randomUUID();
    db.tar.logTrigger(
      transactionId,
      'origin',
      'sync-schedule',
      transactionId,
      {},
    );
    persistActionSet(db.tar, transactionId, [
      {
        actionIndex: 0,
        targetSystem: 'destination',
        transformedPayload: {
          recordKey: 'manager',
          firstName: 'Manager',
          lastName: 'Profile',
          email: 'manager@example.test',
        },
        operation: 'destination.createProfile',
      },
      {
        actionIndex: 1,
        targetSystem: 'destination',
        transformedPayload: {
          recordKey: 'report',
          firstName: 'Report',
          lastName: 'Profile',
          email: 'report@example.test',
        },
        operation: 'destination.createProfile',
        dependencyActionIndexes: [0],
      },
    ]);
    let deliveries = 0;
    const delivery = new ActionDelivery(db, {
      appClient: new MockAppClient(),
      operationRegistry,
      deliver: async () => {
        deliveries += 1;
        return {
          status: 'terminal_failure',
          message: 'manager rejected',
        };
      },
    });

    await delivery.processPending();
    await delivery.processPending();

    expect(deliveries).toBe(1);
    expect(db.prepare(`
      SELECT action_index, status, delivery_attempts
      FROM actions
      WHERE transaction_id = ?
      ORDER BY action_index
    `).all(transactionId)).toEqual([
      { action_index: 0, status: 'FAILED', delivery_attempts: 1 },
      { action_index: 1, status: 'PENDING', delivery_attempts: 0 },
    ]);
  });

  it('does not deliver an Action whose persisted prerequisite is missing', async () => {
    const transactionId = addAction();
    db.prepare(`
      UPDATE actions
      SET dependency_action_indexes = '[99]'
      WHERE transaction_id = ?
    `).run(transactionId);
    let deliveries = 0;

    await new ActionDelivery(db, {
      appClient: new MockAppClient(),
      operationRegistry,
      deliver: async () => {
        deliveries += 1;
        return { status: 'success' };
      },
    }).processPending();

    expect(deliveries).toBe(0);
    expect(db.prepare(`
      SELECT status, delivery_attempts
      FROM actions
      WHERE transaction_id = ?
    `).get(transactionId)).toEqual({
      status: 'PENDING',
      delivery_attempts: 0,
    });
  });

  it.each([
    {
      name: 'unconfigured System Connection',
      options: {},
      message: 'No System Connection configured for destination destination',
    },
    {
      name: 'unconfigured System Connection in mock mode',
      options: { mockOutbound: true },
      message: 'No System Connection configured for destination destination',
    },
    {
      name: 'unavailable System Connection',
      options: {
        connectionTypes: { destination: 'api' as const },
        connectionAvailability: {
          destination: {
            status: 'unavailable' as const,
            error: 'destination destination is offline',
          },
        },
      },
      message:
        'System Connection destination is unavailable: destination destination is offline',
    },
    {
      name: 'unsupported capability',
      options: {
        connectionTypes: { destination: 'sqlite' as const },
        driverRegistry: new ActionDeliveryDriverRegistry(),
      },
      message: 'No Action Delivery Driver registered for destination/sqlite',
    },
  ])('fails explicitly for an $name', async ({ options, message }) => {
    const transactionId = addAction();

    await new ActionDelivery(db, {
      appClient: new MockAppClient(),
      operationRegistry,
      mockOutbound: false,
      ...options,
    }).processPending();

    expect(db.prepare(`
      SELECT status, message
      FROM action_delivery_attempts
      WHERE action_id = (
        SELECT id FROM actions WHERE transaction_id = ?
      )
    `).get(transactionId)).toEqual({
      status: 'FAILED',
      message: expect.stringContaining(message),
    });
  });
});
