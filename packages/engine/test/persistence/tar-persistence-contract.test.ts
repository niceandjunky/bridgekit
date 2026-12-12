// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  initializeDatabase,
  type AsyncAppPersistence,
} from '../../src/persistence/database.js';
import {
  createEngineTarPersistenceEffects,
  createAsyncEngineTar,
  EngineTarPersistenceError,
  getAsyncEngineTar as getRegisteredAsyncEngineTar,
  getSyncEngineTar,
  type EngineTarStorage,
} from '../../src/persistence/engine-tar.js';
import {
  WebhookDeduplicationCacheError,
} from '../../src/persistence/app-persistence-contract.js';
import {
  allAppDatabaseCases,
  openTestAppPersistence as openSharedTestAppPersistence,
} from '../support/live-app-database.js';

describe('Engine TAR persistence contract', () => {
  it('removes superseded TAR operation paths after semantic migration', () => {
    const sources = [
      'src/contracts/sync-persistence.ts',
      'src/persistence/engine-tar.ts',
      'src/persistence/app-persistence-contract.ts',
      'src/persistence/sqlite-app-persistence.ts',
      'src/persistence/remote-app-persistence-execution-contract.ts',
      'src/persistence/mysql-app-persistence-execution.ts',
      'src/persistence/postgres-app-persistence-execution.ts',
    ].map((relativePath) =>
      readFileSync(
        fileURLToPath(
          new URL(`../../${relativePath}`, import.meta.url),
        ),
        'utf8',
      ));

    for (const source of sources) {
      expect(source).not.toContain('RECORD_SYNC_ACTION_SET');
      expect(source).not.toContain('recordProcessedActionSetTar');
      expect(source).not.toContain('ProcessedActionSetTarPersistence');
    }
  });

  it.each(allAppDatabaseCases())(
    'atomically accepts and deduplicates webhooks on $driver',
    async (testCase) => {
      const persistence = await openTestAppPersistence(testCase);
      const tar = getAsyncEngineTar(persistence);
      const sourceId = randomUUID();

      try {
        await expect(tar.acceptWebhook({
          transactionId: randomUUID(),
          sourceSystem: 'contract-source',
          eventType: 'contract.created',
          sourceId,
          rawPayload: { phase: 'accepted' },
        })).resolves.toEqual({ outcome: 'ACCEPTED' });

        await expect(tar.acceptWebhook({
          transactionId: randomUUID(),
          sourceSystem: 'contract-source',
          eventType: 'contract.created',
          sourceId,
          rawPayload: { phase: 'duplicate' },
        })).resolves.toEqual({ outcome: 'DUPLICATE' });
      } finally {
        await persistence.close();
      }
    },
  );

  it.each(allAppDatabaseCases())(
    'accepts only one concurrent duplicate on $driver',
    async (testCase) => {
      const persistence = await openTestAppPersistence(testCase);
      const tar = getAsyncEngineTar(persistence);
      const sourceId = randomUUID();

      try {
        const outcomes = await Promise.all(
          [1, 2, 3, 4].map((competitor) => tar.acceptWebhook({
            transactionId: randomUUID(),
            sourceSystem: 'contract-source',
            eventType: 'contract.created',
            sourceId,
            rawPayload: { competitor },
          })),
        );

        expect(outcomes.filter(({ outcome }) => outcome === 'ACCEPTED'))
          .toHaveLength(1);
        expect(outcomes.filter(({ outcome }) => outcome === 'DUPLICATE'))
          .toHaveLength(3);
        await expect(tar.claimTriggers({
          staleBefore: '1970-01-01T00:00:00.000Z',
          limit: 10,
          maxAttempts: 3,
        })).resolves.toHaveLength(1);
      } finally {
        await persistence.close();
      }
    },
  );

  it.each(allAppDatabaseCases())(
    'scopes duplicate identity to the exact source system and source ID on $driver',
    async (testCase) => {
      const persistence = await openTestAppPersistence(testCase);
      const tar = getAsyncEngineTar(persistence);

      try {
        await expect(tar.acceptWebhook({
          transactionId: randomUUID(),
          sourceSystem: 'Contract-System',
          eventType: 'contract.created',
          sourceId: 'External-Case',
          rawPayload: {},
        })).resolves.toEqual({ outcome: 'ACCEPTED' });
        await expect(tar.acceptWebhook({
          transactionId: randomUUID(),
          sourceSystem: 'contract-system',
          eventType: 'contract.created',
          sourceId: 'External-Case',
          rawPayload: {},
        })).resolves.toEqual({ outcome: 'ACCEPTED' });
        await expect(tar.acceptWebhook({
          transactionId: randomUUID(),
          sourceSystem: 'Contract-System',
          eventType: 'contract.created',
          sourceId: 'external-case',
          rawPayload: {},
        })).resolves.toEqual({ outcome: 'ACCEPTED' });
      } finally {
        await persistence.close();
      }
    },
  );

  it.each(allAppDatabaseCases())(
    'accepts the same source event after the deduplication TTL on $driver',
    async (testCase) => {
      const persistence = await openTestAppPersistence(testCase);
      const tar = getAsyncEngineTar(persistence);
      const sourceId = randomUUID();

      try {
        await tar.acceptWebhook({
          transactionId: randomUUID(),
          sourceSystem: 'contract-source',
          eventType: 'contract.created',
          sourceId,
          rawPayload: { window: 'first' },
          deduplicationTtlMs: 1,
        });
        await new Promise((resolve) => setTimeout(resolve, 10));

        await expect(tar.acceptWebhook({
          transactionId: randomUUID(),
          sourceSystem: 'contract-source',
          eventType: 'contract.created',
          sourceId,
          rawPayload: { window: 'second' },
          deduplicationTtlMs: 1,
        })).resolves.toEqual({ outcome: 'ACCEPTED' });

        const claims = await tar.claimTriggers({
          staleBefore: '1970-01-01T00:00:00.000Z',
          limit: 10,
          maxAttempts: 3,
        });
        expect(claims.map(({ rawPayload }) => rawPayload)).toEqual([
          { window: 'first' },
          { window: 'second' },
        ]);
      } finally {
        await persistence.close();
      }
    },
  );

  it.each(allAppDatabaseCases())(
    'rolls back deduplication when Trigger persistence conflicts on $driver',
    async (testCase) => {
      const persistence = await openTestAppPersistence(testCase);
      const tar = getAsyncEngineTar(persistence);
      const transactionId = randomUUID();
      try {
        await tar.acceptWebhook({
          transactionId,
          sourceSystem: 'contract-source',
          eventType: 'contract.created',
          sourceId: randomUUID(),
          rawPayload: {},
        });

        const conflictingSourceId = randomUUID();
        await expect(tar.acceptWebhook({
          transactionId,
          sourceSystem: 'contract-source',
          eventType: 'contract.created',
          sourceId: conflictingSourceId,
          rawPayload: {},
        })).rejects.toMatchObject({
          name: 'EngineTarPersistenceError',
          category: 'CONFLICT',
          message: expect.stringContaining('already persisted'),
        });

        await expect(tar.acceptWebhook({
          transactionId: randomUUID(),
          sourceSystem: 'contract-source',
          eventType: 'contract.created',
          sourceId: conflictingSourceId,
          rawPayload: {},
        })).resolves.toEqual({ outcome: 'ACCEPTED' });
      } finally {
        await persistence.close();
      }
    },
  );

  it.each(allAppDatabaseCases())(
    'persists no Trigger when deduplication fails on $driver',
    async (testCase) => {
      const persistence = await openTestAppPersistence(testCase);
      const tar = createAsyncEngineTar({
        transaction: (operation) => persistence.transaction((transaction) =>
          operation(createEngineTarPersistenceEffects(transaction.tar, {
            isActionEligibleForDelivery: (actionId) =>
              transaction.sync.isActionEligibleForDelivery(actionId),
            updateDeliveryStatus: (transactionId) =>
              transaction.sync.updateDeliveryStatus(transactionId),
            completeTriggerProcessing: (input) =>
              transaction.sync.completeTriggerProcessing(input),
            claimWebhookDeduplication: async () => {
              throw new Error('dedup cache unavailable');
            },
          } satisfies Omit<
            EngineTarStorage,
            keyof typeof transaction.tar
          >))),
      });

      try {
        await expect(tar.acceptWebhook({
          transactionId: randomUUID(),
          sourceSystem: 'contract-source',
          eventType: 'contract.created',
          sourceId: randomUUID(),
          rawPayload: {},
        })).rejects.toBeInstanceOf(WebhookDeduplicationCacheError);

        await expect(engineTarFor(persistence).claimTriggers({
          staleBefore: '2100-01-01T00:00:00.000Z',
          limit: 10,
          maxAttempts: 3,
        })).resolves.toEqual([]);
      } finally {
        await persistence.close();
      }
    },
  );

  it.each(allAppDatabaseCases())(
    'claims each pending Trigger once on $driver',
    async (testCase) => {
      const persistence = await openTestAppPersistence(testCase);
      const tar = getAsyncEngineTar(persistence);
      const transactionId = randomUUID();

      try {
        await tar.acceptWebhook({
          transactionId,
          sourceSystem: 'contract-source',
          eventType: 'contract.created',
          sourceId: randomUUID(),
          rawPayload: { phase: 'claimed' },
        });

        await expect(tar.claimTriggers({
          staleBefore: '1970-01-01T00:00:00.000Z',
          limit: 10,
          maxAttempts: 3,
        })).resolves.toEqual([{
          transactionId,
          sourceSystem: 'contract-source',
          eventType: 'contract.created',
          rawPayload: { phase: 'claimed' },
          processingAttempt: 1,
        }]);

        await expect(tar.claimTriggers({
          staleBefore: '1970-01-01T00:00:00.000Z',
          limit: 10,
          maxAttempts: 3,
        })).resolves.toEqual([]);
      } finally {
        await persistence.close();
      }
    },
  );

  it.each(allAppDatabaseCases())(
    'claims malformed Trigger payloads for terminal processing on $driver',
    async (testCase) => {
      const persistence = await openTestAppPersistence(testCase);
      const tar = getAsyncEngineTar(persistence);
      const transactionId = randomUUID();

      try {
        await persistence.transaction(async (transaction) => {
          await transaction.execute(`
            INSERT INTO triggers (
              id, source_system, event_type, source_id, raw_payload,
              idempotency_key
            ) VALUES (?, ?, ?, ?, ?, ?)
          `, [
            transactionId,
            'contract-source',
            'contract.created',
            randomUUID(),
            'not-json',
            `${transactionId}#trigger`,
          ]);
        });

        await expect(tar.claimTriggers({
          staleBefore: '1970-01-01T00:00:00.000Z',
          limit: 10,
          maxAttempts: 3,
        })).resolves.toEqual([{
          transactionId,
          sourceSystem: 'contract-source',
          eventType: 'contract.created',
          rawPayload: 'not-json',
          rawPayloadError: expect.any(String),
          processingAttempt: 1,
        }]);
      } finally {
        await persistence.close();
      }
    },
  );

  it.each(allAppDatabaseCases())(
    'completes a zero-Action Trigger on $driver',
    async (testCase) => {
      const persistence = await openTestAppPersistence(testCase);
      const tar = getAsyncEngineTar(persistence);
      const transactionId = randomUUID();

      try {
        await tar.acceptWebhook({
          transactionId,
          sourceSystem: 'contract-source',
          eventType: 'contract.created',
          sourceId: randomUUID(),
          rawPayload: { phase: 'zero-actions' },
        });
        await tar.claimTriggers({
          staleBefore: '1970-01-01T00:00:00.000Z',
          limit: 10,
          maxAttempts: 3,
        });

        await tar.completeTrigger({
          transactionId,
          outcome: 'SUCCESS',
          actions: [],
        });

        await expect(tar.claimTriggers({
          staleBefore: '2100-01-01T00:00:00.000Z',
          limit: 10,
          maxAttempts: 3,
        })).resolves.toEqual([]);
      } finally {
        await persistence.close();
      }
    },
  );

  it.each(allAppDatabaseCases())(
    'commits a complete Action set with stable claims on $driver',
    async (testCase) => {
      const persistence = await openTestAppPersistence(testCase);
      const tar = getAsyncEngineTar(persistence);
      const transactionId = `action-set-${randomUUID()}`;

      try {
        await tar.acceptWebhook({
          transactionId,
          sourceSystem: 'contract-source',
          eventType: 'contract.created',
          sourceId: randomUUID(),
          rawPayload: {},
        });
        await tar.claimTriggers({
          staleBefore: '1970-01-01T00:00:00.000Z',
          limit: 10,
          maxAttempts: 3,
        });

        await tar.completeTrigger({
          transactionId,
          outcome: 'SUCCESS',
          actions: [{
            actionIndex: 0,
            targetSystem: 'first-target',
            transformedPayload: { record: 'first' },
            operation: 'contract.create',
          }, {
            actionIndex: 1,
            targetSystem: 'second-target',
            transformedPayload: { record: 'second' },
            operation: 'contract.update',
          }],
        });

        await expect(tar.claimActions({
          staleBefore: '1970-01-01T00:00:00.000Z',
          limit: 10,
          maxAttempts: 3,
        })).resolves.toEqual([{
          actionId: expect.any(String),
          transactionId,
          actionIndex: 0,
          targetSystem: 'first-target',
          transformedPayload: { record: 'first' },
          idempotencyKey: `${transactionId}#0#action`,
          operation: 'contract.create',
          targetId: null,
          mappingIntent: null,
          dependencyActionIndexes: [],
          deliveryAttempt: 1,
          deliveryPhase: 'DELIVERY',
          deliveryHttpStatus: null,
          deliveryExternalId: null,
          deliveryResponsePayload: null,
        }, {
          actionId: expect.any(String),
          transactionId,
          actionIndex: 1,
          targetSystem: 'second-target',
          transformedPayload: { record: 'second' },
          idempotencyKey: `${transactionId}#1#action`,
          operation: 'contract.update',
          targetId: null,
          mappingIntent: null,
          dependencyActionIndexes: [],
          deliveryAttempt: 1,
          deliveryPhase: 'DELIVERY',
          deliveryHttpStatus: null,
          deliveryExternalId: null,
          deliveryResponsePayload: null,
        }]);
      } finally {
        await persistence.close();
      }
    },
  );

  it.each(allAppDatabaseCases())(
    'commits Sync mappings with the complete Trigger on $driver',
    async (testCase) => {
      const persistence = await openTestAppPersistence(testCase);
      const tar = getAsyncEngineTar(persistence);
      const transactionId = randomUUID();
      const entityId = randomUUID();
      const systemId = randomUUID();

      try {
        await persistence.transaction(async (transaction) => {
          await transaction.execute(`
            INSERT INTO entities (id, name, zod_schema)
            VALUES (?, ?, ?)
          `, [entityId, `Contract Entity ${entityId}`, '{}']);
          await transaction.execute(`
            INSERT INTO systems (id, name, type)
            VALUES (?, ?, ?)
          `, [systemId, `Contract System ${systemId}`, 'contract']);
        });
        await tar.acceptWebhook({
          transactionId,
          sourceSystem: 'contract-source',
          eventType: 'contract.created',
          sourceId: randomUUID(),
          rawPayload: {},
        });
        await tar.claimTriggers({
          staleBefore: '1970-01-01T00:00:00.000Z',
          limit: 10,
          maxAttempts: 3,
        });

        await tar.completeTrigger({
          transactionId,
          outcome: 'SUCCESS',
          actions: [{
            actionIndex: 0,
            targetSystem: 'contract-target',
            transformedPayload: { record: 'mapped' },
            operation: 'contract.create',
          }],
          mappings: [{
            entityId,
            internalId: 'contract-internal-id',
            systemId,
            externalId: 'contract-external-id',
          }],
          desires: [],
        });

        await expect(persistence.resolveMapping(
          entityId,
          'contract-internal-id',
          systemId,
        )).resolves.toBe('contract-external-id');
      } finally {
        await persistence.close();
      }
    },
  );

  it.each(allAppDatabaseCases())(
    'links completed Actions to the current desired state on $driver',
    async (testCase) => {
      const persistence = await openTestAppPersistence(testCase);
      const tar = getAsyncEngineTar(persistence);
      const firstTransactionId = randomUUID();
      const secondTransactionId = randomUUID();
      const entityId = randomUUID();
      const sourceSystemId = randomUUID();
      const targetSystemId = randomUUID();
      const internalId = `contract-${randomUUID()}`;
      const sourceExternalId = `external-${randomUUID()}`;

      try {
        await persistence.transaction(async (transaction) => {
          await transaction.execute(`
            INSERT INTO entities (id, name, zod_schema)
            VALUES (?, ?, ?)
          `, [entityId, `Contract Entity ${entityId}`, '{}']);
          await transaction.execute(`
            INSERT INTO systems (id, name, type)
            VALUES
              (?, ?, ?),
              (?, ?, ?)
          `, [
            sourceSystemId,
            `Contract Source ${sourceSystemId}`,
            'contract',
            targetSystemId,
            `Contract Target ${targetSystemId}`,
            'contract',
          ]);
        });

        const firstDesire = await persistence.sync.observeDesire({
          entityId,
          internalId,
          sourceSystemId,
          sourceExternalId,
          targetSystemId,
          sourceVersion: { kind: 'integer', value: '1' },
          observedAt: '2026-12-11T00:00:00.000Z',
          completeSnapshot: true,
          desiredSignature: 'first-desired-state',
        });
        expect(firstDesire.desireObservation).toEqual({
          accepted: true,
          generation: 1,
          superseded: false,
        });

        await tar.acceptWebhook({
          transactionId: firstTransactionId,
          sourceSystem: 'contract-source',
          eventType: 'contract.created',
          sourceId: randomUUID(),
          rawPayload: { generation: 1 },
        });
        await tar.claimTriggers({
          staleBefore: '1970-01-01T00:00:00.000Z',
          limit: 10,
          maxAttempts: 3,
        });
        await tar.completeTrigger({
          transactionId: firstTransactionId,
          outcome: 'SUCCESS',
          actions: [{
            actionIndex: 0,
            targetSystem: targetSystemId,
            transformedPayload: { generation: 1 },
            operation: 'contract.update',
          }],
          mappings: [],
          desires: [{
            observed: true,
            actionIndex: 0,
            identity: {
              entityId,
              internalId,
              sourceSystemId,
              sourceExternalId,
              targetSystemId,
              generation: 1,
            },
          }],
        });

        const secondDesire = await persistence.sync.observeDesire({
          entityId,
          internalId,
          sourceSystemId,
          sourceExternalId,
          targetSystemId,
          sourceVersion: { kind: 'integer', value: '2' },
          observedAt: '2026-12-11T01:00:00.000Z',
          completeSnapshot: true,
          desiredSignature: 'second-desired-state',
        });
        expect(secondDesire.desireObservation).toEqual({
          accepted: true,
          generation: 2,
          superseded: true,
        });

        await tar.acceptWebhook({
          transactionId: secondTransactionId,
          sourceSystem: 'contract-source',
          eventType: 'contract.created',
          sourceId: randomUUID(),
          rawPayload: { generation: 2 },
        });
        await tar.claimTriggers({
          staleBefore: '1970-01-01T00:00:00.000Z',
          limit: 10,
          maxAttempts: 3,
        });
        await tar.completeTrigger({
          transactionId: secondTransactionId,
          outcome: 'SUCCESS',
          actions: [{
            actionIndex: 0,
            targetSystem: targetSystemId,
            transformedPayload: { generation: 2 },
            operation: 'contract.update',
          }],
          mappings: [],
          desires: [{
            observed: false,
            actionIndex: 0,
            entityId,
            internalId,
            targetSystemId,
          }],
        });

        const thirdDesire = await persistence.sync.observeDesire({
          entityId,
          internalId,
          sourceSystemId,
          sourceExternalId,
          targetSystemId,
          sourceVersion: { kind: 'integer', value: '3' },
          observedAt: '2026-12-11T02:00:00.000Z',
          completeSnapshot: true,
          desiredSignature: 'third-desired-state',
        });
        expect(thirdDesire.desireObservation).toEqual({
          accepted: true,
          generation: 3,
          superseded: true,
        });

        await expect(tar.claimActions({
          staleBefore: '1970-01-01T00:00:00.000Z',
          limit: 10,
          maxAttempts: 3,
        })).resolves.toEqual([]);
      } finally {
        await persistence.close();
      }
    },
  );

  it.each(allAppDatabaseCases())(
    'rolls back the complete Action set on $driver',
    async (testCase) => {
      const persistence = await openTestAppPersistence(testCase);
      const tar = getAsyncEngineTar(persistence);
      const transactionId = randomUUID();

      try {
        await tar.acceptWebhook({
          transactionId,
          sourceSystem: 'contract-source',
          eventType: 'contract.created',
          sourceId: randomUUID(),
          rawPayload: {},
        });
        await tar.claimTriggers({
          staleBefore: '1970-01-01T00:00:00.000Z',
          limit: 10,
          maxAttempts: 3,
        });

        await expect(tar.completeTrigger({
          transactionId,
          outcome: 'SUCCESS',
          actions: [{
            actionIndex: 0,
            targetSystem: 'first-target',
            transformedPayload: { inserted: true },
            operation: 'contract.create',
          }, {
            actionIndex: 1,
            targetSystem: 'second-target',
            transformedPayload: 1n,
            operation: 'contract.create',
          }],
        })).rejects.toMatchObject({
          name: 'EngineTarPersistenceError',
          category: 'INTEGRITY',
        });

        await expect(tar.claimActions({
          staleBefore: '1970-01-01T00:00:00.000Z',
          limit: 10,
          maxAttempts: 3,
        })).resolves.toEqual([]);
      } finally {
        await persistence.close();
      }
    },
  );

  it.each(allAppDatabaseCases())(
    'rolls back Sync mappings with the Action set on $driver',
    async (testCase) => {
      const persistence = await openTestAppPersistence(testCase);
      const tar = getAsyncEngineTar(persistence);
      const transactionId = randomUUID();
      const entityId = randomUUID();
      const systemId = randomUUID();

      try {
        await persistence.transaction(async (transaction) => {
          await transaction.execute(`
            INSERT INTO entities (id, name, zod_schema)
            VALUES (?, ?, ?)
          `, [entityId, `Contract Entity ${entityId}`, '{}']);
          await transaction.execute(`
            INSERT INTO systems (id, name, type)
            VALUES (?, ?, ?)
          `, [systemId, `Contract System ${systemId}`, 'contract']);
        });
        await tar.acceptWebhook({
          transactionId,
          sourceSystem: 'contract-source',
          eventType: 'contract.created',
          sourceId: randomUUID(),
          rawPayload: {},
        });
        await tar.claimTriggers({
          staleBefore: '1970-01-01T00:00:00.000Z',
          limit: 10,
          maxAttempts: 3,
        });

        await expect(tar.completeTrigger({
          transactionId,
          outcome: 'SUCCESS',
          actions: [{
            actionIndex: 0,
            targetSystem: systemId,
            transformedPayload: 1n,
            operation: 'contract.create',
          }],
          mappings: [{
            entityId,
            internalId: 'contract-internal-id',
            systemId,
            externalId: 'contract-external-id',
          }],
          desires: [],
        })).rejects.toMatchObject({
          name: 'EngineTarPersistenceError',
          category: 'INTEGRITY',
        });

        await expect(persistence.resolveMapping(
          entityId,
          'contract-internal-id',
          systemId,
        )).resolves.toBeUndefined();
        await expect(tar.claimActions({
          staleBefore: '1970-01-01T00:00:00.000Z',
          limit: 10,
          maxAttempts: 3,
        })).resolves.toEqual([]);
      } finally {
        await persistence.close();
      }
    },
  );

  it.each(allAppDatabaseCases())(
    'blocks dependent Actions until prerequisites succeed on $driver',
    async (testCase) => {
      const persistence = await openTestAppPersistence(testCase);
      const tar = getAsyncEngineTar(persistence);
      const transactionId = randomUUID();

      try {
        await tar.acceptWebhook({
          transactionId,
          sourceSystem: 'contract-source',
          eventType: 'contract.created',
          sourceId: randomUUID(),
          rawPayload: {},
        });
        await tar.claimTriggers({
          staleBefore: '1970-01-01T00:00:00.000Z',
          limit: 10,
          maxAttempts: 3,
        });
        await tar.completeTrigger({
          transactionId,
          outcome: 'SUCCESS',
          actions: [{
            actionIndex: 0,
            targetSystem: 'prerequisite',
            transformedPayload: { step: 1 },
            operation: 'contract.create',
          }, {
            actionIndex: 1,
            targetSystem: 'dependent',
            transformedPayload: { step: 2 },
            operation: 'contract.create',
            dependencyActionIndexes: [0],
          }],
        });

        const [prerequisite] = await tar.claimActions({
          staleBefore: '1970-01-01T00:00:00.000Z',
          limit: 10,
          maxAttempts: 3,
        });
        expect(prerequisite.actionIndex).toBe(0);

        await tar.recordActionOutcome({
          action: prerequisite,
          outcome: 'SUCCESS',
          httpStatus: 201,
          responsePayload: { created: true },
          deliveryCompleted: {
            at: '2026-12-11T00:00:00.000Z',
            httpStatus: 201,
            responsePayload: { created: true },
            externalId: 'record-1',
          },
        });

        const [dependent] = await tar.claimActions({
          staleBefore: '1970-01-01T00:00:00.000Z',
          limit: 10,
          maxAttempts: 3,
        });
        expect(dependent.actionIndex).toBe(1);
        expect(dependent.dependencyActionIndexes).toEqual([0]);
      } finally {
        await persistence.close();
      }
    },
  );

  it.each(allAppDatabaseCases())(
    'keeps a newer generation blocked while its predecessor remains pending on $driver',
    async (testCase) => {
      const persistence = await openTestAppPersistence(testCase);
      const tar = getAsyncEngineTar(persistence);
      const transactionId = randomUUID();

      try {
        await tar.acceptWebhook({
          transactionId,
          sourceSystem: 'contract-source',
          eventType: 'contract.created',
          sourceId: randomUUID(),
          rawPayload: {},
        });
        await tar.claimTriggers({
          staleBefore: '1970-01-01T00:00:00.000Z',
          limit: 10,
          maxAttempts: 3,
        });
        await tar.completeTrigger({
          transactionId,
          outcome: 'SUCCESS',
          actions: [{
            actionIndex: 0,
            targetSystem: 'generation-target',
            transformedPayload: { generation: 1 },
            operation: 'contract.update',
          }, {
            actionIndex: 1,
            targetSystem: 'generation-target',
            transformedPayload: { generation: 2 },
            operation: 'contract.update',
          }],
        });
        await persistence.execute(`
          UPDATE actions
          SET
            desire_entity_id = ?,
            desire_source_system_id = ?,
            desire_source_external_id = ?,
            desire_target_system_id = ?,
            desire_generation = action_index + 1
          WHERE transaction_id = ?
        `, [
          'entity-record',
          'system-source',
          'source-record',
          'system-target',
          transactionId,
        ]);

        await expect(tar.claimActions({
          staleBefore: '1970-01-01T00:00:00.000Z',
          limit: 10,
          maxAttempts: 3,
        })).resolves.toMatchObject([{
          actionIndex: 0,
          deliveryAttempt: 1,
        }]);
      } finally {
        await persistence.close();
      }
    },
  );

  it.each(allAppDatabaseCases())(
    'records retry outcomes without changing Action identity on $driver',
    async (testCase) => {
      const persistence = await openTestAppPersistence(testCase);
      const tar = getAsyncEngineTar(persistence);
      const transactionId = `retry-${randomUUID()}`;

      try {
        await tar.acceptWebhook({
          transactionId,
          sourceSystem: 'contract-source',
          eventType: 'contract.created',
          sourceId: randomUUID(),
          rawPayload: {},
        });
        await tar.claimTriggers({
          staleBefore: '1970-01-01T00:00:00.000Z',
          limit: 10,
          maxAttempts: 3,
        });
        await tar.completeTrigger({
          transactionId,
          outcome: 'SUCCESS',
          actions: [{
            actionIndex: 0,
            targetSystem: 'retry-target',
            transformedPayload: { record: 'retry' },
            operation: 'contract.create',
          }],
        });
        const [firstClaim] = await tar.claimActions({
          staleBefore: '1970-01-01T00:00:00.000Z',
          limit: 10,
          maxAttempts: 3,
        });

        await expect(tar.recordActionOutcome({
          action: firstClaim,
          outcome: 'RETRY_PENDING',
          httpStatus: 503,
          responsePayload: { retry: true },
          message: 'temporary failure',
          ambiguous: true,
        })).resolves.toEqual({
          actionId: firstClaim.actionId,
          transactionId,
          actionIndex: 0,
          attemptNumber: 1,
          status: 'RETRY_PENDING',
          httpStatus: 503,
          responsePayload: { retry: true },
        });

        await expect(tar.claimActions({
          staleBefore: '1970-01-01T00:00:00.000Z',
          limit: 10,
          maxAttempts: 3,
        })).resolves.toEqual([{
          ...firstClaim,
          deliveryAttempt: 2,
        }]);
      } finally {
        await persistence.close();
      }
    },
  );

  it.each(allAppDatabaseCases())(
    'rejects outcome identity that no longer matches the claimed Action on $driver',
    async (testCase) => {
      const persistence = await openTestAppPersistence(testCase);
      const tar = getAsyncEngineTar(persistence);
      const transactionId = randomUUID();

      try {
        await tar.acceptWebhook({
          transactionId,
          sourceSystem: 'contract-source',
          eventType: 'contract.created',
          sourceId: randomUUID(),
          rawPayload: {},
        });
        await tar.claimTriggers({
          staleBefore: '1970-01-01T00:00:00.000Z',
          limit: 10,
          maxAttempts: 3,
        });
        await tar.completeTrigger({
          transactionId,
          outcome: 'SUCCESS',
          actions: [{
            actionIndex: 0,
            targetSystem: 'identity-target',
            transformedPayload: {},
            operation: 'contract.create',
          }],
        });
        const [claimed] = await tar.claimActions({
          staleBefore: '1970-01-01T00:00:00.000Z',
          limit: 10,
          maxAttempts: 3,
        });

        await expect(tar.recordActionOutcome({
          action: {
            ...claimed,
            idempotencyKey: 'mutated-idempotency-key',
          },
          outcome: 'SUCCESS',
          httpStatus: 200,
          responsePayload: { accepted: true },
        })).rejects.toMatchObject({
          name: 'EngineTarPersistenceError',
          category: 'INVALID_TRANSITION',
        });

        await expect(tar.recordActionOutcome({
          action: claimed,
          outcome: 'SUCCESS',
          httpStatus: 200,
          responsePayload: { accepted: true },
        })).resolves.toMatchObject({
          actionId: claimed.actionId,
          status: 'SUCCESS',
        });
      } finally {
        await persistence.close();
      }
    },
  );

  it.each(allAppDatabaseCases())(
    'fills a batch past an ineligible Action on $driver',
    async (testCase) => {
      const persistence = await openTestAppPersistence(testCase);
      const tar = getAsyncEngineTar(persistence);
      const transactionId = randomUUID();

      try {
        await tar.acceptWebhook({
          transactionId,
          sourceSystem: 'contract-source',
          eventType: 'contract.created',
          sourceId: randomUUID(),
          rawPayload: {},
        });
        await tar.claimTriggers({
          staleBefore: '1970-01-01T00:00:00.000Z',
          limit: 10,
          maxAttempts: 3,
        });
        await tar.completeTrigger({
          transactionId,
          outcome: 'SUCCESS',
          actions: [{
            actionIndex: 0,
            targetSystem: 'generation-target',
            transformedPayload: { generation: 2 },
            operation: 'contract.update',
          }, {
            actionIndex: 1,
            targetSystem: 'generation-target',
            transformedPayload: { generation: 1 },
            operation: 'contract.update',
          }],
        });
        await persistence.execute(`
          UPDATE actions
          SET
            desire_entity_id = ?,
            desire_source_system_id = ?,
            desire_source_external_id = ?,
            desire_target_system_id = ?,
            desire_generation = CASE action_index WHEN 0 THEN 2 ELSE 1 END
          WHERE transaction_id = ?
        `, [
          'entity-record',
          'system-source',
          'source-record',
          'system-target',
          transactionId,
        ]);

        await expect(tar.claimActions({
          staleBefore: '1970-01-01T00:00:00.000Z',
          limit: 1,
          maxAttempts: 3,
        })).resolves.toMatchObject([{
          actionIndex: 1,
          deliveryAttempt: 1,
        }]);
      } finally {
        await persistence.close();
      }
    },
  );

  it.each(allAppDatabaseCases())(
    'fills a batch past an excluded Action on $driver',
    async (testCase) => {
      const persistence = await openTestAppPersistence(testCase);
      const tar = getAsyncEngineTar(persistence);
      const transactionId = randomUUID();

      try {
        await tar.acceptWebhook({
          transactionId,
          sourceSystem: 'contract-source',
          eventType: 'contract.created',
          sourceId: randomUUID(),
          rawPayload: {},
        });
        await tar.claimTriggers({
          staleBefore: '1970-01-01T00:00:00.000Z',
          limit: 10,
          maxAttempts: 3,
        });
        await tar.completeTrigger({
          transactionId,
          outcome: 'SUCCESS',
          actions: [{
            actionIndex: 0,
            targetSystem: 'excluded-target',
            transformedPayload: {},
            operation: 'contract.create',
          }, {
            actionIndex: 1,
            targetSystem: 'eligible-target',
            transformedPayload: {},
            operation: 'contract.create',
          }],
        });
        const [excluded] = await tar.claimActions({
          staleBefore: '1970-01-01T00:00:00.000Z',
          limit: 1,
          maxAttempts: 3,
        });
        await tar.recordActionOutcome({
          action: excluded,
          outcome: 'RETRY_PENDING',
          httpStatus: 503,
          responsePayload: { retry: true },
        });

        const [eligible] = await tar.claimActions({
          staleBefore: '1970-01-01T00:00:00.000Z',
          limit: 1,
          maxAttempts: 3,
          excludeActionIds: [excluded.actionId],
        });
        expect(eligible).toMatchObject({
          transactionId,
          actionIndex: 1,
          deliveryAttempt: 1,
        });
      } finally {
        await persistence.close();
      }
    },
  );

  it.each(allAppDatabaseCases())(
    'exhausts a retryable final outcome through the TAR seam on $driver',
    async (testCase) => {
      const persistence = await openTestAppPersistence(testCase);
      const tar = getAsyncEngineTar(persistence);
      const transactionId = randomUUID();

      try {
        await tar.acceptWebhook({
          transactionId,
          sourceSystem: 'contract-source',
          eventType: 'contract.created',
          sourceId: randomUUID(),
          rawPayload: {},
        });
        await tar.claimTriggers({
          staleBefore: '1970-01-01T00:00:00.000Z',
          limit: 10,
          maxAttempts: 3,
        });
        await tar.completeTrigger({
          transactionId,
          outcome: 'SUCCESS',
          actions: [{
            actionIndex: 0,
            targetSystem: 'exhaustion-target',
            transformedPayload: {},
            operation: 'contract.create',
          }],
        });
        const [firstClaim] = await tar.claimActions({
          staleBefore: '1970-01-01T00:00:00.000Z',
          limit: 10,
          maxAttempts: 2,
        });
        await tar.recordActionOutcome({
          action: firstClaim,
          maxAttempts: 2,
          outcome: 'RETRY_PENDING',
          httpStatus: 503,
          responsePayload: { attempt: 1 },
          message: 'temporary failure',
        });
        const [finalClaim] = await tar.claimActions({
          staleBefore: '1970-01-01T00:00:00.000Z',
          limit: 10,
          maxAttempts: 2,
        });

        await expect(tar.recordActionOutcome({
          action: finalClaim,
          maxAttempts: 2,
          outcome: 'RETRY_PENDING',
          httpStatus: 503,
          responsePayload: { attempt: 2 },
          message: 'temporary failure',
        })).resolves.toMatchObject({
          attemptNumber: 2,
          status: 'FAILED',
        });
        await expect(tar.claimActions({
          staleBefore: '2100-01-01T00:00:00.000Z',
          limit: 10,
          maxAttempts: 2,
        })).resolves.toEqual([]);
      } finally {
        await persistence.close();
      }
    },
  );

  it.each(allAppDatabaseCases())(
    'reclaims stale Actions and exhausts delivery attempts on $driver',
    async (testCase) => {
      const persistence = await openTestAppPersistence(testCase);
      const tar = getAsyncEngineTar(persistence);
      const transactionId = randomUUID();

      try {
        await tar.acceptWebhook({
          transactionId,
          sourceSystem: 'contract-source',
          eventType: 'contract.created',
          sourceId: randomUUID(),
          rawPayload: {},
        });
        await tar.claimTriggers({
          staleBefore: '1970-01-01T00:00:00.000Z',
          limit: 10,
          maxAttempts: 3,
        });
        await tar.completeTrigger({
          transactionId,
          outcome: 'SUCCESS',
          actions: [{
            actionIndex: 0,
            targetSystem: 'retry-target',
            transformedPayload: {},
            operation: 'contract.create',
          }],
        });

        const [firstClaim] = await tar.claimActions({
          staleBefore: '1970-01-01T00:00:00.000Z',
          limit: 10,
          maxAttempts: 2,
        });
        await expect(tar.claimActions({
          staleBefore: '2100-01-01T00:00:00.000Z',
          limit: 10,
          maxAttempts: 2,
        })).resolves.toEqual([]);
        const [secondClaim] = await tar.claimActions({
          staleBefore: '1970-01-01T00:00:00.000Z',
          limit: 10,
          maxAttempts: 2,
        });
        expect(secondClaim.deliveryAttempt).toBe(2);

        await expect(tar.claimActions({
          staleBefore: '2100-01-01T00:00:00.000Z',
          limit: 10,
          maxAttempts: 2,
        })).resolves.toEqual([]);
        expect(secondClaim.actionId).toBe(firstClaim.actionId);
      } finally {
        await persistence.close();
      }
    },
  );

  it.each(allAppDatabaseCases())(
    'reclaims stale Triggers and enforces processing exhaustion on $driver',
    async (testCase) => {
      const persistence = await openTestAppPersistence(testCase);
      const tar = getAsyncEngineTar(persistence);
      const transactionId = randomUUID();

      try {
        await tar.acceptWebhook({
          transactionId,
          sourceSystem: 'contract-source',
          eventType: 'contract.created',
          sourceId: randomUUID(),
          rawPayload: {},
        });
        const [firstClaim] = await tar.claimTriggers({
          staleBefore: '1970-01-01T00:00:00.000Z',
          limit: 10,
          maxAttempts: 2,
        });
        const [secondClaim] = await tar.claimTriggers({
          staleBefore: '2100-01-01T00:00:00.000Z',
          limit: 10,
          maxAttempts: 2,
        });
        expect(firstClaim.processingAttempt).toBe(1);
        expect(secondClaim.processingAttempt).toBe(2);

        await expect(tar.claimTriggers({
          staleBefore: '2100-01-01T00:00:00.000Z',
          limit: 10,
          maxAttempts: 2,
        })).resolves.toEqual([]);
      } finally {
        await persistence.close();
      }
    },
  );

  it.each(allAppDatabaseCases())(
    'continues claiming after exhausting a Trigger on $driver',
    async (testCase) => {
      const persistence = await openTestAppPersistence(testCase);
      const tar = getAsyncEngineTar(persistence);
      const exhaustedTransactionId = randomUUID();
      const eligibleTransactionId = randomUUID();

      try {
        await tar.acceptWebhook({
          transactionId: exhaustedTransactionId,
          sourceSystem: 'contract-source',
          eventType: 'contract.created',
          sourceId: randomUUID(),
          rawPayload: { state: 'exhausted' },
        });
        await tar.claimTriggers({
          staleBefore: '1970-01-01T00:00:00.000Z',
          limit: 10,
          maxAttempts: 3,
        });
        await tar.completeTrigger({
          transactionId: exhaustedTransactionId,
          outcome: 'RETRY',
          error: 'temporary processing failure',
        });
        await tar.acceptWebhook({
          transactionId: eligibleTransactionId,
          sourceSystem: 'contract-source',
          eventType: 'contract.created',
          sourceId: randomUUID(),
          rawPayload: { state: 'eligible' },
        });
        await persistence.transaction(async (transaction) => {
          await transaction.execute(
            'UPDATE triggers SET created_at = ? WHERE id = ?',
            ['2000-01-01T00:00:00.000Z', exhaustedTransactionId],
          );
          await transaction.execute(
            'UPDATE triggers SET created_at = ? WHERE id = ?',
            ['2001-01-01T00:00:00.000Z', eligibleTransactionId],
          );
        });

        await expect(tar.claimTriggers({
          staleBefore: '2100-01-01T00:00:00.000Z',
          limit: 1,
          maxAttempts: 1,
        })).resolves.toEqual([expect.objectContaining({
          transactionId: eligibleTransactionId,
          processingAttempt: 1,
        })]);
      } finally {
        await persistence.close();
      }
    },
  );

  it.each(allAppDatabaseCases())(
    'records retryable and terminal Trigger completion on $driver',
    async (testCase) => {
      const persistence = await openTestAppPersistence(testCase);
      const tar = getAsyncEngineTar(persistence);
      const transactionId = randomUUID();

      try {
        await tar.acceptWebhook({
          transactionId,
          sourceSystem: 'contract-source',
          eventType: 'contract.created',
          sourceId: randomUUID(),
          rawPayload: { state: 'retry' },
        });
        const [firstClaim] = await tar.claimTriggers({
          staleBefore: '1970-01-01T00:00:00.000Z',
          limit: 10,
          maxAttempts: 3,
        });
        await tar.completeTrigger({
          transactionId,
          outcome: 'RETRY',
          error: 'temporary processing failure',
        });

        const [secondClaim] = await tar.claimTriggers({
          staleBefore: '1970-01-01T00:00:00.000Z',
          limit: 10,
          maxAttempts: 3,
        });
        expect(firstClaim.processingAttempt).toBe(1);
        expect(secondClaim.processingAttempt).toBe(2);

        await tar.completeTrigger({
          transactionId,
          outcome: 'FAILED',
          error: 'terminal processing failure',
        });
        await expect(tar.claimTriggers({
          staleBefore: '2100-01-01T00:00:00.000Z',
          limit: 10,
          maxAttempts: 3,
        })).resolves.toEqual([]);
      } finally {
        await persistence.close();
      }
    },
  );

  it.each(allAppDatabaseCases())(
    'records a terminal worker failure on $driver',
    async (testCase) => {
      const persistence = await openTestAppPersistence(testCase);
      const tar = getAsyncEngineTar(persistence);
      const transactionId = randomUUID();

      try {
        await tar.recordWorkerFailure({
          transactionId,
          workerName: 'processing',
          message: 'worker stopped unexpectedly',
        });

        await expect(persistence.tar.loadTriggerStatus(transactionId))
          .resolves.toBe('processed');
        await expect(persistence.tar.loadResult(transactionId, 0))
          .resolves.toEqual({
            status: 'FAILED',
            http_status: null,
            response_payload: JSON.stringify({
              error: 'worker stopped unexpectedly',
            }),
          });
        await expect(tar.claimTriggers({
          staleBefore: '2100-01-01T00:00:00.000Z',
          limit: 10,
          maxAttempts: 3,
        })).resolves.toEqual([]);
        await expect(tar.claimActions({
          staleBefore: '2100-01-01T00:00:00.000Z',
          limit: 10,
          maxAttempts: 3,
        })).resolves.toEqual([]);
      } finally {
        await persistence.close();
      }
    },
  );

  it.each(allAppDatabaseCases())(
    'resumes mapping persistence without redelivering on $driver',
    async (testCase) => {
      const persistence = await openTestAppPersistence(testCase);
      const tar = getAsyncEngineTar(persistence);
      const transactionId = randomUUID();

      try {
        await tar.acceptWebhook({
          transactionId,
          sourceSystem: 'contract-source',
          eventType: 'contract.created',
          sourceId: randomUUID(),
          rawPayload: {},
        });
        await tar.claimTriggers({
          staleBefore: '1970-01-01T00:00:00.000Z',
          limit: 10,
          maxAttempts: 3,
        });
        await tar.completeTrigger({
          transactionId,
          outcome: 'SUCCESS',
          actions: [{
            actionIndex: 0,
            targetSystem: 'mapping-target',
            transformedPayload: {},
            operation: 'contract.create',
          }],
        });
        const [deliveryClaim] = await tar.claimActions({
          staleBefore: '1970-01-01T00:00:00.000Z',
          limit: 10,
          maxAttempts: 3,
        });

        await tar.recordActionOutcome({
          action: deliveryClaim,
          outcome: 'RETRY_PENDING',
          httpStatus: 201,
          responsePayload: { externalId: 'record-1' },
          nextPhase: 'MAPPING_PERSISTENCE',
          deliveryCompleted: {
            at: '2026-12-11T00:00:00.000Z',
            httpStatus: 201,
            responsePayload: { externalId: 'record-1' },
            externalId: 'record-1',
          },
        });

        const [mappingClaim] = await tar.claimActions({
          staleBefore: '1970-01-01T00:00:00.000Z',
          limit: 10,
          maxAttempts: 3,
        });
        expect(mappingClaim).toEqual({
          ...deliveryClaim,
          deliveryAttempt: 2,
          deliveryPhase: 'MAPPING_PERSISTENCE',
          deliveryHttpStatus: 201,
          deliveryExternalId: 'record-1',
          deliveryResponsePayload: { externalId: 'record-1' },
        });

        await expect(tar.recordActionOutcome({
          action: mappingClaim,
          outcome: 'SUCCESS',
          httpStatus: 201,
          responsePayload: { externalId: 'record-1' },
          nextPhase: 'MAPPING_PERSISTENCE',
        })).resolves.toMatchObject({
          status: 'SUCCESS',
          attemptNumber: 2,
        });
        await expect(tar.claimActions({
          staleBefore: '2100-01-01T00:00:00.000Z',
          limit: 10,
          maxAttempts: 3,
        })).resolves.toEqual([]);
      } finally {
        await persistence.close();
      }
    },
  );

  it.each(allAppDatabaseCases())(
    'classifies invalid Trigger transitions on $driver',
    async (testCase) => {
      const persistence = await openTestAppPersistence(testCase);
      const tar = engineTarFor(persistence);
      const transactionId = randomUUID();

      try {
        await tar.acceptWebhook({
          transactionId,
          sourceSystem: 'contract-source',
          eventType: 'contract.created',
          sourceId: randomUUID(),
          rawPayload: {},
        });

        await expect(tar.completeTrigger({
          transactionId,
          outcome: 'SUCCESS',
          actions: [],
        })).rejects.toMatchObject({
          name: 'EngineTarPersistenceError',
          category: 'INVALID_TRANSITION',
        });
      } finally {
        await persistence.close();
      }
    },
  );

  it.each(allAppDatabaseCases())(
    'classifies unavailable persistence consistently on $driver',
    async (testCase) => {
      const persistence = await openTestAppPersistence(testCase);
      const tar = engineTarFor(persistence);
      await persistence.close();

      await expect(tar.acceptWebhook({
        transactionId: randomUUID(),
        sourceSystem: 'contract-source',
        eventType: 'contract.created',
        sourceId: randomUUID(),
        rawPayload: {},
      })).rejects.toBeInstanceOf(EngineTarPersistenceError);
      await expect(tar.acceptWebhook({
        transactionId: randomUUID(),
        sourceSystem: 'contract-source',
        eventType: 'contract.created',
        sourceId: randomUUID(),
        rawPayload: {},
      })).rejects.toMatchObject({ category: 'UNAVAILABLE' });
    },
  );

  it.each(allAppDatabaseCases())(
    'classifies unknown outcome persistence failures on $driver',
    async (testCase) => {
      const persistence = await openTestAppPersistence(testCase);
      const tar = engineTarFor(persistence);
      const transactionId = randomUUID();

      try {
        await tar.acceptWebhook({
          transactionId,
          sourceSystem: 'contract-source',
          eventType: 'contract.created',
          sourceId: randomUUID(),
          rawPayload: {},
        });
        await tar.claimTriggers({
          staleBefore: '1970-01-01T00:00:00.000Z',
          limit: 10,
          maxAttempts: 3,
        });
        await tar.completeTrigger({
          transactionId,
          outcome: 'SUCCESS',
          actions: [{
            actionIndex: 0,
            targetSystem: 'unknown-error-target',
            transformedPayload: {},
            operation: 'contract.create',
          }],
        });
        const [action] = await tar.claimActions({
          staleBefore: '1970-01-01T00:00:00.000Z',
          limit: 10,
          maxAttempts: 3,
        });
        const circular: Record<string, unknown> = {};
        circular.self = circular;

        await expect(tar.recordActionOutcome({
          action,
          outcome: 'FAILED',
          httpStatus: null,
          responsePayload: circular,
        })).rejects.toMatchObject({
          name: 'EngineTarPersistenceError',
          category: 'UNKNOWN',
        });
      } finally {
        await persistence.close();
      }
    },
  );

  it('preserves the synchronous SQLite compatibility adapter', () => {
    const persistence = initializeDatabase(':memory:');

    try {
      const result = getSyncEngineTar(persistence).acceptWebhook({
        transactionId: randomUUID(),
        sourceSystem: 'contract-source',
        eventType: 'contract.created',
        sourceId: randomUUID(),
        rawPayload: {},
      });

      expect(result).toEqual({ outcome: 'ACCEPTED' });
      expect(result).not.toBeInstanceOf(Promise);
    } finally {
      persistence.close();
    }
  });
});

function getAsyncEngineTar(persistence: AsyncAppPersistence) {
  return getRegisteredAsyncEngineTar(persistence);
}

async function openTestAppPersistence(
  testCase: Parameters<typeof openSharedTestAppPersistence>[0],
) {
  const persistence = await openSharedTestAppPersistence(testCase);
  try {
    await persistence.transaction(async (transaction) => {
      await transaction.execute(
        `DELETE FROM triggers
         WHERE source_system IN (
           'contract-source',
           'contract-system',
           'Contract-System'
         )`,
      );
      await transaction.execute(
        `DELETE FROM dedup_cache
         WHERE source_system IN (
           'contract-source',
           'contract-system',
           'Contract-System'
         )`,
      );
    });
    return persistence;
  } catch (error) {
    await persistence.close();
    throw error;
  }
}

function engineTarFor(persistence: AsyncAppPersistence) {
  return getAsyncEngineTar(persistence);
}
