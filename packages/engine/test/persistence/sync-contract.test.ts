// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  AsyncSyncScheduleService,
} from '../../src/sync/async-schedule.js';
import {
  allAppDatabaseCases,
  liveAppDatabaseCases,
  liveAppDatabaseUnavailableMessage,
  openTestAppPersistence,
  openTestReadOnlySyncPersistence,
  type TestAppDatabaseCase,
} from '../support/live-app-database.js';
import {
  createAsyncEngineSyncLifecyclePersistenceEffects,
  getAsyncEngineSyncLifecycle,
  registerAsyncEngineSyncLifecycle,
  type AsyncEngineSyncLifecyclePersistenceEffects,
} from '../../src/persistence/engine-sync-lifecycle.js';
import {
  getSelectedSyncStorageCapabilities,
} from '../../src/persistence/sync-storage-capabilities.js';
import * as publicEngine from '../../src/index.js';
import * as persistenceFacade from '../../src/persistence/index.js';
import {
  SyncPersistenceOperationError,
} from '../../src/contracts/sync-persistence.js';

const databaseCases = allAppDatabaseCases().map((testCase) =>
  testCase.driver === 'sqlite'
    ? {
        ...testCase,
        connection: join(
          tmpdir(),
          `bridgekit-sync-contract-${randomUUID()}.db`,
        ),
      }
    : testCase
);

if (liveAppDatabaseCases().length === 0) {
  process.stderr.write(`${liveAppDatabaseUnavailableMessage()}\n`);
  describe('live Sync contract', () => {
    it.skip('UNCONFIGURED: requires a configured server database', () => {});
  });
}

describe('Sync persistence facade', () => {
  it('exposes the supported runtime persistence capabilities', () => {
    expect(Object.keys(persistenceFacade).sort()).toEqual([
      'SyncBootstrapInspectionError',
      'SyncPersistenceCommandError',
      'SyncPersistenceOperationError',
      'composeSyncPersistenceContributionFactories',
      'createAppPersistenceFacade',
      'defineSyncPersistenceContribution',
      'getEngineTar',
      'openAsyncAppPersistence',
      'openReadOnlySyncBootstrapInspection',
      'openSyncPersistence',
    ]);
  });
});

describe.each(databaseCases)(
  '$driver Sync contract',
  (testCase) => {
    it('registers a Sync Schedule through the canonical module', async () => {
      const persistence = await openTestAppPersistence(testCase);
      const processName = `canonical-schedule-${randomUUID()}`;
      try {
        const registered = await persistence.sync.registerSyncSchedule({
          processName,
          sourceSystem: 'canonical-source',
          eventType: 'canonical.sync',
          bootstrapPolicy: 'none',
          recurrence: { type: 'hourly', minute: 20 },
          timeZone: 'UTC',
          now: new Date('2030-01-01T00:00:00.000Z'),
        });

        expect(registered).toEqual({
          processName,
          sourceSystem: 'canonical-source',
          eventType: 'canonical.sync',
          bootstrapPolicy: 'none',
          revision: '0',
          recurrence: { type: 'hourly', minute: 20 },
          timeZone: 'UTC',
          enabled: true,
          nextDueAt: '2030-01-01T00:20:00.000Z',
        });
        await expect(persistence.sync.inspectSyncSchedule({
          processName,
          now: new Date('2030-01-01T00:10:00.000Z'),
        })).resolves.toMatchObject({
          processName,
          revision: '0',
          enabled: true,
          nextDueAt: '2030-01-01T00:20:00.000Z',
          due: false,
        });
      } finally {
        await persistence.execute(
          'DELETE FROM sync_schedules WHERE process_name = ?',
          [processName],
        );
        await closePersistenceForCase(persistence, testCase);
      }
    });

    it('releases an async Schedule claim through the canonical module',
      async () => {
        const persistence = await openTestAppPersistence(testCase);
        const processName =
          `canonical-async-retry-${randomUUID()}`;
        let syncRunId: string | undefined;
        let triggerId: string | undefined;
        try {
          const service = new AsyncSyncScheduleService(persistence);
          const definition = {
            processName,
            sourceSystem: 'canonical-source',
            eventType: 'canonical.sync',
            bootstrapPolicy: 'none' as const,
            recurrence: { type: 'hourly' as const, minute: 10 },
            timeZone: 'UTC',
          };
          await service.register(
            definition,
            new Date('2030-01-01T00:00:00.000Z'),
          );

          const outcome = await service.advance(definition, {
            owner: 'worker-a',
            now: new Date('2030-01-01T00:11:00.000Z'),
            processClaim: async () => {
              throw new Error('SOURCE_UNAVAILABLE');
            },
          });

          expect(outcome).toMatchObject({
            status: 'RETRY_RELEASED',
            processName,
            scheduledOccurrenceAt: '2030-01-01T00:10:00.000Z',
            attempts: 1,
            errorCategory: 'UNEXPECTED_ERROR',
          });
          if (outcome.status !== 'RETRY_RELEASED') {
            throw new Error(`Expected retry release, received ${outcome.status}`);
          }
          syncRunId = outcome.runId;
          triggerId = outcome.triggerId;
          await expect(
            persistence.sync.inspectSyncRun(outcome.runId),
          ).resolves.toEqual({
            id: outcome.runId,
            processName,
            scheduledOccurrenceAt: '2030-01-01T00:10:00.000Z',
            triggerId: outcome.triggerId,
            phase: 'PENDING_POLL',
            attempts: 1,
            leaseOwner: null,
            leaseExpiresAt: null,
            completedAt: null,
            errorMessage: 'UNEXPECTED_ERROR',
          });
          await expect(persistence.sync.inspectSyncSchedule({
            processName,
            now: new Date('2030-01-01T00:11:00.000Z'),
          })).resolves.toMatchObject({
            processName,
            enabled: true,
            activeRunId: outcome.runId,
          });
        } finally {
          if (syncRunId !== undefined) {
            await persistence.execute(
              'DELETE FROM sync_runs WHERE id = ?',
              [syncRunId],
            );
          }
          if (triggerId !== undefined) {
            await persistence.execute(
              'DELETE FROM triggers WHERE id = ?',
              [triggerId],
            );
          }
          await persistence.execute(
            'DELETE FROM sync_schedules WHERE process_name = ?',
            [processName],
          );
          await closePersistenceForCase(persistence, testCase);
        }
      });

    it('preserves infrastructure causes with semantic operation context',
      async () => {
        const persistence = await openTestAppPersistence(testCase);
        await closePersistenceForCase(persistence, testCase);

        const operation = persistence.sync.registerSyncSchedule({
          processName: `closed-persistence-${randomUUID()}`,
          sourceSystem: 'canonical-source',
          eventType: 'canonical.sync',
          bootstrapPolicy: 'none',
          recurrence: { type: 'hourly', minute: 10 },
          timeZone: 'UTC',
        });

        await expect(operation).rejects.toSatisfy((error: unknown) =>
          error instanceof SyncPersistenceOperationError &&
          error.operation === 'REGISTER_SYNC_SCHEDULE' &&
          error.cause !== undefined
        );
      });

    it('owns Sync Run lock and retry durability atomically', async () => {
      const persistence = await openTestAppPersistence(testCase);
      const suffix = randomUUID();
      const processName = `canonical-run-${suffix}`;
      let syncRunId: string | undefined;
      let triggerId: string | undefined;
      try {
        await persistence.sync.registerSyncSchedule({
          processName,
          sourceSystem: 'canonical-source',
          eventType: 'canonical.sync',
          bootstrapPolicy: 'none',
          recurrence: { type: 'hourly', minute: 20 },
          timeZone: 'UTC',
          now: new Date('2030-01-01T00:00:00.000Z'),
        });
        const request = await persistence.sync.requestManualSyncRun({
          processName,
          requestedAt: new Date('2030-01-01T00:21:00.000Z'),
        });
        if (!request.accepted) {
          throw new Error(`Expected manual Sync Run acceptance: ${request.reason}`);
        }
        syncRunId = request.runId;
        triggerId = request.triggerId;

        await expect(persistence.sync.lockSyncRun({
          syncRunId,
          leaseOwner: 'worker-a',
          leaseExpiresAt: '2030-01-01T00:26:00.000Z',
          now: new Date('2030-01-01T00:21:00.000Z'),
        })).resolves.toMatchObject({
          id: syncRunId,
          processName,
          phase: 'PENDING_POLL',
          attempts: 1,
          leaseOwner: 'worker-a',
          leaseExpiresAt: '2030-01-01T00:26:00.000Z',
        });
        await expect(persistence.sync.renewSyncRunLease({
          syncRunId,
          leaseOwner: 'worker-a',
          leaseExpiresAt: '2030-01-01T00:28:00.000Z',
          now: new Date('2030-01-01T00:21:15.000Z'),
        })).resolves.toMatchObject({
          id: syncRunId,
          attempts: 1,
          leaseOwner: 'worker-a',
          leaseExpiresAt: '2030-01-01T00:28:00.000Z',
        });
        await expect(persistence.sync.lockSyncRun({
          syncRunId,
          leaseOwner: 'worker-b',
          leaseExpiresAt: '2030-01-01T00:27:00.000Z',
          now: new Date('2030-01-01T00:21:30.000Z'),
        })).rejects.toMatchObject({
          name: 'SyncPersistenceCommandError',
          code: 'LEASE_LOST',
        });
        await expect(persistence.sync.retrySyncRun({
          syncRunId,
          leaseOwner: 'worker-a',
          errorMessage: 'SOURCE_UNAVAILABLE',
          now: new Date('2030-01-01T00:22:00.000Z'),
        })).resolves.toMatchObject({
          kind: 'RETRY_SYNC_RUN',
          occurrenceType: 'SYNC_RUN',
          occurrenceId: syncRunId,
          state: 'PENDING_POLL',
        });
        await expect(persistence.sync.inspectSyncRun(syncRunId)).resolves.toEqual({
          id: syncRunId,
          processName,
          scheduledOccurrenceAt: '2030-01-01T00:21:00.000Z',
          triggerId,
          phase: 'PENDING_POLL',
          attempts: 1,
          leaseOwner: null,
          leaseExpiresAt: null,
          completedAt: null,
          errorMessage: 'SOURCE_UNAVAILABLE',
        });
        await persistence.sync.lockSyncRun({
          syncRunId,
          leaseOwner: 'worker-c',
          leaseExpiresAt: '2030-01-01T00:29:00.000Z',
          now: new Date('2030-01-01T00:22:00.000Z'),
        });
        await persistence.execute(`
          UPDATE sync_schedules
          SET active_run_id = NULL,
              lease_owner = NULL,
              lease_expires_at = NULL
          WHERE process_name = ?
        `, [processName]);

        await expect(persistence.sync.retrySyncRun({
          syncRunId,
          leaseOwner: 'worker-c',
          errorMessage: 'ROLLBACK_TEST',
          now: new Date('2030-01-01T00:23:00.000Z'),
        })).rejects.toMatchObject({
          name: 'SyncPersistenceCommandError',
          code: 'LEASE_LOST',
        });
        await expect(persistence.sync.inspectSyncRun(syncRunId)).resolves
          .toMatchObject({
            phase: 'PENDING_POLL',
            leaseOwner: 'worker-c',
            leaseExpiresAt: '2030-01-01T00:29:00.000Z',
            errorMessage: 'SOURCE_UNAVAILABLE',
          });
        await expect(persistence.sync.lockSyncRun({
          syncRunId: 'missing-run',
          leaseOwner: 'worker-a',
          leaseExpiresAt: '2030-01-01T00:27:00.000Z',
          now: new Date('2030-01-01T00:22:00.000Z'),
        })).rejects.toMatchObject({
          name: 'SyncPersistenceCommandError',
          code: 'NOT_FOUND',
        });
      } finally {
        if (syncRunId !== undefined) {
          await persistence.execute(
            'DELETE FROM sync_runs WHERE id = ?',
            [syncRunId],
          );
        }
        if (triggerId !== undefined) {
          await persistence.execute(
            'DELETE FROM triggers WHERE id = ?',
            [triggerId],
          );
        }
        await persistence.execute(
          'DELETE FROM sync_schedules WHERE process_name = ?',
          [processName],
        );
        await closePersistenceForCase(persistence, testCase);
      }
    });

    it('completes and fails Sync Runs with atomic schedule release', async () => {
      const persistence = await openTestAppPersistence(testCase);
      const suffix = randomUUID();
      const processName = `canonical-finalization-${suffix}`;
      const cleanupRunIds: string[] = [];
      const cleanupTriggerIds: string[] = [];
      try {
        await persistence.sync.registerSyncSchedule({
          processName,
          sourceSystem: 'canonical-source',
          eventType: 'canonical.sync',
          bootstrapPolicy: 'none',
          recurrence: { type: 'hourly', minute: 30 },
          timeZone: 'UTC',
          now: new Date('2030-01-01T00:00:00.000Z'),
        });
        const failedRequest = await persistence.sync.requestManualSyncRun({
          processName,
          requestedAt: new Date('2030-01-01T00:30:00.000Z'),
        });
        if (!failedRequest.accepted) {
          throw new Error(`Expected failed run admission: ${failedRequest.reason}`);
        }
        cleanupRunIds.push(failedRequest.runId);
        cleanupTriggerIds.push(failedRequest.triggerId);
        await persistence.sync.lockSyncRun({
          syncRunId: failedRequest.runId,
          leaseOwner: 'worker-failure',
          leaseExpiresAt: '2030-01-01T00:35:00.000Z',
          now: new Date('2030-01-01T00:30:00.000Z'),
        });

        await expect(persistence.sync.failSyncRun({
          syncRunId: failedRequest.runId,
          leaseOwner: 'worker-failure',
          errorMessage: 'SOURCE_UNAVAILABLE',
          now: new Date('2030-01-01T00:31:00.000Z'),
        })).resolves.toMatchObject({
          kind: 'FAIL_SYNC_RUN',
          occurrenceType: 'SYNC_RUN',
          occurrenceId: failedRequest.runId,
          state: 'FAILED',
        });
        await expect(persistence.sync.inspectSyncRun(
          failedRequest.runId,
        )).resolves.toMatchObject({
          phase: 'FAILED',
          leaseOwner: null,
          leaseExpiresAt: null,
          errorMessage: 'SOURCE_UNAVAILABLE',
          completedAt: expect.any(String),
        });

        const completedRequest = await persistence.sync.requestManualSyncRun({
          processName,
          requestedAt: new Date('2030-01-01T00:36:00.000Z'),
        });
        if (!completedRequest.accepted) {
          throw new Error(
            `Expected completed run admission: ${completedRequest.reason}`,
          );
        }
        cleanupRunIds.push(completedRequest.runId);
        cleanupTriggerIds.push(completedRequest.triggerId);
        await persistence.sync.lockSyncRun({
          syncRunId: completedRequest.runId,
          leaseOwner: 'worker-completion',
          leaseExpiresAt: '2030-01-01T00:41:00.000Z',
          now: new Date('2030-01-01T00:36:00.000Z'),
        });
        await expect(persistence.sync.completeSyncRun({
          syncRunId: completedRequest.runId,
          leaseOwner: 'worker-completion',
          now: new Date('2030-01-01T00:37:00.000Z'),
        })).resolves.toMatchObject({
          kind: 'COMPLETE_SYNC_RUN',
          occurrenceType: 'SYNC_RUN',
          occurrenceId: completedRequest.runId,
          state: 'COMPLETE',
        });
        await expect(persistence.sync.inspectSyncRun(
          completedRequest.runId,
        )).resolves.toMatchObject({
          phase: 'COMPLETE',
          leaseOwner: null,
          leaseExpiresAt: null,
          errorMessage: null,
          completedAt: expect.any(String),
        });
        await expect(persistence.sync.inspectSyncSchedule({
          processName,
          now: new Date('2030-01-01T00:37:00.000Z'),
        })).resolves.not.toHaveProperty('activeRunId');
      } finally {
        for (const syncRunId of cleanupRunIds) {
          await persistence.execute(
            'DELETE FROM sync_runs WHERE id = ?',
            [syncRunId],
          );
        }
        for (const triggerId of cleanupTriggerIds) {
          await persistence.execute(
            'DELETE FROM triggers WHERE id = ?',
            [triggerId],
          );
        }
        await persistence.execute(
          'DELETE FROM sync_schedules WHERE process_name = ?',
          [processName],
        );
        await closePersistenceForCase(persistence, testCase);
      }
    });

    it('selects one private grouped Sync storage capability set',
      async () => {
        const persistence = await openTestAppPersistence(testCase);
        try {
          const selected = getSelectedSyncStorageCapabilities(persistence);

          expect(getSelectedSyncStorageCapabilities(persistence)).toBe(
            selected,
          );
          expect(selected).toEqual({
            schedule: expect.any(Object),
            syncOccurrence: expect.any(Object),
            pollingReconciliation: expect.any(Object),
            bootstrap: expect.any(Object),
            identityDesiredState: expect.any(Object),
            syncTarMaterialization: expect.any(Object),
          });
          expect(persistence.sync).not.toHaveProperty('storageCapabilities');
          expect('lockSyncSchedule' in persistence.sync).toBe(false);
          expect(persistence).not.toHaveProperty('storageCapabilities');
          expect(publicEngine).not.toHaveProperty(
            'getSelectedSyncStorageCapabilities',
          );
          await persistence.transaction(async (transaction) => {
            const transactionStorage =
              getSelectedSyncStorageCapabilities(transaction);
            expect(getSelectedSyncStorageCapabilities(transaction)).toBe(
              transactionStorage,
            );
          });
          await expect(Promise.resolve(selected.schedule.load({
            processName: 'missing-schedule',
          }))).resolves.toEqual({ kind: 'MISSING' });
          await expect(Promise.resolve(selected.syncOccurrence.load({
            syncRunId: 'missing-run',
          }))).resolves.toEqual({ kind: 'MISSING' });
          await expect(Promise.resolve(
            selected.pollingReconciliation.load({
              pollingRunId: 'missing-polling-run',
            }),
          )).resolves.toEqual({ kind: 'MISSING' });
          await expect(Promise.resolve(selected.bootstrap.load({
            bootstrapRunId: 'missing-bootstrap-run',
          }))).resolves.toEqual({ kind: 'MISSING' });
          await expect(Promise.resolve(
            selected.syncTarMaterialization.load({
              transactionId: 'missing-trigger',
            }),
          )).resolves.toEqual({ kind: 'MISSING' });
        } finally {
          await closePersistenceForCase(persistence, testCase);
        }
      });

    it('normalizes complete Bootstrap activation evidence',
      async () => {
        const persistence = await openTestAppPersistence(testCase);
        const suffix = randomUUID();
        const processName = `storage-activation-${suffix}`;
        const bootstrapRunId = `bootstrap-activation-${suffix}`;
        const sourcePollingRunId = `source-polling-${suffix}`;
        const targetPollingRunId = `target-polling-${suffix}`;
        const sourceSystemId = `activation-source-${suffix}`;
        const targetSystemId = `activation-target-${suffix}`;
        const entityId = `activation-entity-${suffix}`;
        try {
          await persistence.execute(`
            INSERT INTO systems (id, name, type)
            VALUES (?, ?, 'api'), (?, ?, 'api')
          `, [
            sourceSystemId,
            sourceSystemId,
            targetSystemId,
            targetSystemId,
          ]);
          await persistence.execute(`
            INSERT INTO entities (id, name, zod_schema)
            VALUES (?, ?, '{}')
          `, [entityId, entityId]);
          await persistence.execute(`
            INSERT INTO polling_runs (
              id, system_id, entity_id, completed_at, record_count, status
            ) VALUES
              (?, ?, ?, CURRENT_TIMESTAMP, 1, 'SUCCESS'),
              (?, ?, ?, CURRENT_TIMESTAMP, 1, 'SUCCESS')
          `, [
            sourcePollingRunId,
            sourceSystemId,
            entityId,
            targetPollingRunId,
            targetSystemId,
            entityId,
          ]);
          await persistence.execute(`
            INSERT INTO sync_bootstrap_runs (
              id, process_name, source_system_id, target_system_id, entity_id,
              sync_run_id, source_polling_run_id, target_polling_run_id,
              status
            ) VALUES (
              ?, ?, ?, ?, ?, ?, ?, ?, 'AWAITING_ACTIVATION'
            )
          `, [
            bootstrapRunId,
            processName,
            sourceSystemId,
            targetSystemId,
            entityId,
            `sync-run-${suffix}`,
            sourcePollingRunId,
            targetPollingRunId,
          ]);
          await persistence.execute(`
            INSERT INTO sync_logs (
              id, system_id, entity_id, external_id, payload,
              identity_projection, transfer_projection,
              source_representation, sync_run_id, polling_run_id
            ) VALUES
              (?, ?, ?, ?, ?, '{}', ?, '{}', ?, ?),
              (?, ?, ?, ?, ?, '{}', ?, '{}', ?, ?)
          `, [
            `source-log-${suffix}`,
            sourceSystemId,
            entityId,
            `source-record-${suffix}`,
            JSON.stringify({ id: `source-record-${suffix}` }),
            JSON.stringify({ name: 'Source projection' }),
            `sync-run-${suffix}`,
            sourcePollingRunId,
            `target-log-${suffix}`,
            targetSystemId,
            entityId,
            `target-record-${suffix}`,
            '{}',
            JSON.stringify({ name: 'Delivered projection' }),
            `sync-run-${suffix}`,
            targetPollingRunId,
          ]);
          await persistence.execute(`
            INSERT INTO sync_bootstrap_outcomes (
              bootstrap_run_id, system_id, external_id, outcome, reason,
              candidate_ids, evidence, proposal
            ) VALUES (?, ?, ?, 'AUTO_MATCH', 'MATCHED', '[]', '{}', ?)
          `, [
            bootstrapRunId,
            sourceSystemId,
            `source-record-${suffix}`,
            JSON.stringify({
              approvedTargetSystemRecordId: `target-record-${suffix}`,
            }),
          ]);

          const evidence = await Promise.resolve(
            getSelectedSyncStorageCapabilities(persistence)
              .bootstrap.loadActivationEvidence({ bootstrapRunId }),
          );

          expect(evidence).toEqual({
            kind: 'FOUND',
            value: {
              sourceSystemId,
              targetSystemId,
              entityId,
              sourcePollingRunId,
              targetPollingRunId,
              sourceRecordCount: 1,
              targetRecordCount: 1,
              sourceRecords: [{
                externalId: `source-record-${suffix}`,
                payload: { id: `source-record-${suffix}` },
                transferProjection: { name: 'Source projection' },
              }],
              targetRecords: [{
                externalId: `target-record-${suffix}`,
                transferProjection: { name: 'Delivered projection' },
              }],
              outcomes: [{
                identity: {
                  systemId: sourceSystemId,
                  externalId: `source-record-${suffix}`,
                },
                outcome: 'AUTO_MATCH',
                proposal: {
                  approvedTargetSystemRecordId: `target-record-${suffix}`,
                },
              }],
            },
          });
        } finally {
          await persistence.execute(`
            DELETE FROM sync_bootstrap_outcomes
            WHERE bootstrap_run_id = ?
          `, [bootstrapRunId]);
          await persistence.execute(`
            DELETE FROM sync_logs WHERE polling_run_id IN (?, ?)
          `, [sourcePollingRunId, targetPollingRunId]);
          await persistence.execute(`
            DELETE FROM sync_bootstrap_runs WHERE id = ?
          `, [bootstrapRunId]);
          await persistence.execute(`
            DELETE FROM polling_runs WHERE id IN (?, ?)
          `, [sourcePollingRunId, targetPollingRunId]);
          await persistence.execute(`
            DELETE FROM entities WHERE id = ?
          `, [entityId]);
          await persistence.execute(`
            DELETE FROM systems WHERE id IN (?, ?)
          `, [sourceSystemId, targetSystemId]);
          await closePersistenceForCase(persistence, testCase);
        }
      });

    it('exposes normalized Schedule effects and revision conflicts',
      async () => {
        const persistence = await openTestAppPersistence(testCase);
        const processName = `storage-schedule-${randomUUID()}`;
        const definition = {
          processName,
          sourceSystem: 'storage-source',
          eventType: 'storage.sync',
          bootstrapPolicy: 'none' as const,
          recurrence: { type: 'hourly' as const, minute: 10 },
          timeZone: 'UTC',
        };
        try {
          await new AsyncSyncScheduleService(persistence).register(
            definition,
            new Date('2030-01-01T00:00:00.000Z'),
          );
          const storage = getSelectedSyncStorageCapabilities(persistence);
          const initial = await storage.schedule.load({ processName });
          if (initial.kind !== 'FOUND') {
            throw new Error('Expected registered Sync Schedule storage');
          }

          const effect = {
            processName,
            recurrence: { type: 'hourly', minute: 20 } as const,
            timeZone: 'Europe/Berlin',
            nextDueAt: '2030-01-01T01:20:00.000Z',
            expectedRevision: initial.value.revision,
          };
          await expect(Promise.resolve(
            storage.schedule.updateRecurrence(effect),
          )).resolves.toEqual({
            kind: 'APPLIED',
            affectedRows: 1,
          });
          await expect(Promise.resolve(
            storage.schedule.updateRecurrence(effect),
          )).resolves.toEqual({
            kind: 'CONFLICT',
            affectedRows: 0,
          });
          await expect(Promise.resolve(storage.schedule.load({
            processName,
          }))).resolves.toMatchObject({
            kind: 'FOUND',
            value: {
              processName,
              sourceSystem: 'storage-source',
              eventType: 'storage.sync',
              bootstrapPolicy: 'none',
              recurrence: { type: 'hourly', minute: 20 },
              timeZone: 'Europe/Berlin',
              enabled: true,
              nextDueAt: '2030-01-01T01:20:00.000Z',
              lastOccurrenceAt: null,
              activeRunId: null,
              revision: initial.value.revision + 1,
            },
          });
        } finally {
          try {
            await persistence.execute(
              'DELETE FROM sync_schedules WHERE process_name = ?',
              [processName],
            );
          } finally {
            await closePersistenceForCase(persistence, testCase);
          }
        }
      });

    it('normalizes occurrence claim, failure, and history storage',
      async () => {
        const persistence = await openTestAppPersistence(testCase);
        const suffix = randomUUID();
        const processName = `storage-occurrence-${suffix}`;
        const syncRunId = `sync-run-${suffix}`;
        const triggerId = `trigger-${suffix}`;
        try {
          await new AsyncSyncScheduleService(persistence).register({
            processName,
            sourceSystem: 'storage-source',
            eventType: 'storage.sync',
            bootstrapPolicy: 'none',
            recurrence: { type: 'hourly', minute: 15 },
            timeZone: 'UTC',
          }, new Date('2030-01-01T00:00:00.000Z'));
          const storage = getSelectedSyncStorageCapabilities(persistence);
          await persistence.transaction(async (transaction) => {
            const transactionStorage =
              getSelectedSyncStorageCapabilities(transaction);
            await Promise.resolve(transactionStorage.syncOccurrence.create({
              syncRunId,
              triggerId,
              processName,
              scheduledOccurrenceAt: '2030-01-01T01:15:00.000Z',
              sourceSystem: 'storage-source',
              eventType: 'storage.sync',
              sourceId: `schedule:${processName}:2030-01-01T01:15:00.000Z`,
              rawPayload: {
                processName,
                scheduledOccurrenceAt: '2030-01-01T01:15:00.000Z',
              },
              idempotencyKey: `${triggerId}#trigger`,
              leaseOwner: 'worker-a',
              leaseExpiresAt: '2030-01-01T01:20:00.000Z',
            }));
            await Promise.resolve(
              transactionStorage.schedule.attachOccurrence({
                processName,
                scheduledOccurrenceAt: '2030-01-01T01:15:00.000Z',
                syncRunId,
                leaseOwner: 'worker-a',
                leaseExpiresAt: '2030-01-01T01:20:00.000Z',
              }),
            );
          });
          await expect(Promise.resolve(storage.syncOccurrence.claimPhase({
            syncRunId,
            leaseOwner: 'worker-a',
            leaseFenceAt: '2030-01-01T01:16:00.000Z',
            phase: 'POLLING',
          }))).resolves.toEqual({ kind: 'CLAIMED', affectedRows: 1 });
          await expect(Promise.resolve(storage.syncOccurrence.release({
            syncRunId,
            leaseOwner: 'worker-a',
            now: '2030-01-01T01:16:30.000Z',
            errorMessage: 'SOURCE_UNAVAILABLE',
          }))).resolves.toEqual({ kind: 'APPLIED', affectedRows: 1 });
          await expect(Promise.resolve(storage.syncOccurrence.load({
            syncRunId,
          }))).resolves.toMatchObject({
            kind: 'FOUND',
            value: {
              syncRunId,
              processName,
              scheduledOccurrenceAt: '2030-01-01T01:15:00.000Z',
              triggerId,
              phase: 'PENDING_POLL',
              attempts: 1,
              leaseOwner: null,
              leaseExpiresAt: null,
              completedAt: null,
              errorMessage: 'SOURCE_UNAVAILABLE',
            },
          });
        } finally {
          await persistence.execute(
            'DELETE FROM sync_runs WHERE id = ?',
            [syncRunId],
          );
          await persistence.execute(
            'DELETE FROM triggers WHERE id = ?',
            [triggerId],
          );
          await persistence.execute(
            'DELETE FROM sync_schedules WHERE process_name = ?',
            [processName],
          );
          await closePersistenceForCase(persistence, testCase);
        }
      });

    it('publishes normalized Poll Run history and preserves alias mappings',
      async () => {
        const persistence = await openTestAppPersistence(testCase);
        const suffix = randomUUID();
        const sourceSystemId = `poll-history-source-${suffix}`;
        const entityId = `poll-history-entity-${suffix}`;
        const syncRunId = `poll-history-run-${suffix}`;
        const pollingRunId = `poll-history-poll-${suffix}`;
        try {
          await persistence.execute(`
            INSERT INTO systems (id, name, type)
            VALUES (?, ?, 'api')
          `, [sourceSystemId, sourceSystemId]);
          await persistence.execute(`
            INSERT INTO entities (id, name, zod_schema)
            VALUES (?, ?, '{}')
          `, [entityId, entityId]);
          await persistence.execute(`
            INSERT INTO mappings (
              id, entity_id, system_id, internal_id, external_id, state
            ) VALUES (?, ?, ?, ?, ?, 'MAPPED')
          `, [
            `mapping-${suffix}`,
            entityId,
            sourceSystemId,
            `internal-${suffix}`,
            `legacy-${suffix}`,
          ]);

          await expect(persistence.sync.acquirePolling({
            pollingRunId,
            system: {
              id: sourceSystemId,
              name: sourceSystemId,
              connectionType: 'api',
            },
            entity: { id: entityId, name: entityId, schema: {} },
            syncRunId,
            failureName: 'Poll history failed',
            emptySnapshotMessage: 'Poll history was empty',
            loadRecords: async () => [{
              id: `log-${suffix}`,
              externalId: `current-${suffix}`,
              identifier: null,
              mappingExternalIdAliases: [`legacy-${suffix}`],
              identityProjection: { id: `current-${suffix}` },
              transferProjection: { active: true },
              sourceRepresentation: { id: `current-${suffix}` },
              observationMetadata: { sourceVersion: 7 },
            }],
          })).resolves.toMatchObject({
            occurrenceId: pollingRunId,
            recordCount: 1,
            state: 'SUCCESS',
          });

          await expect(Promise.resolve(
            persistence.sync.listLatestSyncLogs(sourceSystemId, entityId),
          )).resolves.toEqual([{
            id: `log-${suffix}`,
            system_id: sourceSystemId,
            external_id: `current-${suffix}`,
            identifier: null,
            payload: JSON.stringify({ id: `current-${suffix}` }),
            transfer_projection: JSON.stringify({ active: true }),
            observation_metadata:
              JSON.stringify({ sourceVersion: 7 }),
            polling_run_id: pollingRunId,
          }]);
          const mapping = await persistence.execute<{ state: string }>(`
            SELECT state
            FROM mappings
            WHERE entity_id = ? AND external_id = ?
          `, [entityId, `legacy-${suffix}`]);
          expect(mapping.rows).toEqual([{ state: 'MAPPED' }]);
        } finally {
          try {
            await persistence.execute(
              'DELETE FROM sync_logs WHERE polling_run_id = ?',
              [pollingRunId],
            );
            await persistence.execute(
              'DELETE FROM polling_runs WHERE id = ?',
              [pollingRunId],
            );
            await persistence.execute(
              'DELETE FROM mappings WHERE entity_id = ?',
              [entityId],
            );
            await persistence.execute(
              'DELETE FROM entities WHERE id = ?',
              [entityId],
            );
            await persistence.execute(
              'DELETE FROM systems WHERE id = ?',
              [sourceSystemId],
            );
          } finally {
            await closePersistenceForCase(persistence, testCase);
          }
        }
      });

    it('persists schedules and Bootstrap admission under read-only inspection',
      async () => {
        const persistence = await openTestAppPersistence(testCase);
        const transitionDispatches: {
          readonly mode: 'read' | 'write';
          readonly kind: string;
        }[] = [];
        const persistenceEffects =
          createAsyncEngineSyncLifecyclePersistenceEffects(persistence.sync);
        const recordingEffects: AsyncEngineSyncLifecyclePersistenceEffects = {
          read: (operation) => {
            transitionDispatches.push({
              mode: 'read',
              kind: operation.kind,
            });
            return persistenceEffects.read(operation);
          },
          write: (operation) => {
            transitionDispatches.push({
              mode: 'write',
              kind: operation.kind,
            });
            return persistenceEffects.write(operation);
          },
        };
        registerAsyncEngineSyncLifecycle(persistence, {
          effects: recordingEffects,
        });
        const lifecycle = getAsyncEngineSyncLifecycle(persistence);
        const processName = `matrix-sync-${randomUUID()}`;
        const definition = {
          processName,
          sourceSystem: 'matrix-source',
          eventType: 'matrix.sync',
          bootstrapPolicy: 'required-once' as const,
          recurrence: { type: 'hourly' as const, minute: 0 },
          timeZone: 'UTC',
        };
        try {
          const service = new AsyncSyncScheduleService(persistence);
          await service.register(
            definition,
            new Date('2026-02-03T04:05:06.000Z'),
          );
          const storageSchedule =
            await getSelectedSyncStorageCapabilities(persistence)
              .schedule.load({
                processName,
              });
          expect(storageSchedule).toMatchObject({
            kind: 'FOUND',
            value: {
              processName,
              enabled: false,
              recurrence: {
                type: 'hourly',
                minute: 0,
              },
              timeZone: 'UTC',
              nextDueAt: expect.any(String),
              activeRunId: null,
              revision: expect.any(Number),
            },
          });
          if (storageSchedule.kind !== 'FOUND') {
            throw new Error('Expected selected Sync Schedule storage');
          }
          expect(typeof storageSchedule.value.enabled).toBe('boolean');
          expect(typeof storageSchedule.value.nextDueAt).toBe('string');
          const waiting = await lifecycle.inspectBootstrap({
            processName,
          });
          expect(waiting.phase).toBe('AWAITING_START');
          await expect(service.advance(definition, {
            owner: 'matrix-worker',
            now: new Date('2026-02-03T05:01:00.000Z'),
            processClaim: vi.fn(),
          })).resolves.toEqual({
            status: 'BOOTSTRAP_GATED',
            processName,
          });

          const starts = await Promise.allSettled([
            lifecycle.executeBootstrapOperatorCommand({
              kind: 'START',
              processName,
              bootstrapRunId: waiting.bootstrapRunId,
              expectedRevision: waiting.revision,
            }),
            lifecycle.executeBootstrapOperatorCommand({
              kind: 'START',
              processName,
              bootstrapRunId: waiting.bootstrapRunId,
              expectedRevision: waiting.revision,
            }),
          ]);
          expect(starts.filter(({ status }) =>
            status === 'fulfilled')).toHaveLength(1);
          expect(starts.filter(({ status }) =>
            status === 'rejected')).toHaveLength(1);
          await expect(lifecycle.inspectBootstrap({
            processName,
            bootstrapRunId: waiting.bootstrapRunId,
          })).resolves.toMatchObject({
            phase: 'BOOTSTRAPPING',
          });

          const inspection = await openTestReadOnlySyncPersistence(testCase);
          try {
            await expect(Promise.resolve(inspection.inspectSyncSchedule({
              processName,
            }))).resolves.toMatchObject({
              processName,
              bootstrapGate: {
                policy: 'required-once',
                required: true,
              },
            });
            await expect(Promise.resolve().then(() =>
              inspection.enableSyncSchedule({
                processName,
                now: new Date('2026-02-03T05:02:00.000Z'),
              })
            )).rejects.toThrow(/readonly|cannot mutate/iu);
          } finally {
            await inspection.close();
          }

          const syncProcessName = `matrix-sync-run-${randomUUID()}`;
          const sourceSystemId = `matrix-source-${randomUUID()}`;
          const targetSystemId = `matrix-target-${randomUUID()}`;
          const entityId = `matrix-entity-${randomUUID()}`;
          const syncDefinition = {
            processName: syncProcessName,
            sourceSystem: sourceSystemId,
            eventType: 'matrix.sync',
            bootstrapPolicy: 'none' as const,
            recurrence: { type: 'hourly' as const, minute: 0 },
            timeZone: 'UTC',
          };
          await persistence.execute(`
            INSERT INTO systems (id, name, type) VALUES
              (?, ?, 'api'),
              (?, ?, 'api')
          `, [
            sourceSystemId,
            sourceSystemId,
            targetSystemId,
            targetSystemId,
          ]);
          await persistence.execute(`
            INSERT INTO entities (id, name, zod_schema)
            VALUES (?, ?, '{}')
          `, [entityId, entityId]);
          await service.register(
            syncDefinition,
            new Date('2026-02-03T04:05:06.000Z'),
          );
          const processClaim = vi.fn(async (claim: {
            id: string;
          }) => {
            const pollingRunId = `matrix-poll-${randomUUID()}`;
            const records = [{
              id: `matrix-log-${randomUUID()}`,
              externalId: 'matrix-record-1',
              identifier: null,
              mappingExternalIdAliases: [],
              identityProjection: { id: 'matrix-record-1' },
              transferProjection: { id: 'matrix-record-1' },
              sourceRepresentation: { id: 'matrix-record-1' },
              observationMetadata: {},
            }] as const;
            const acquired = await lifecycle.acquirePolling({
              pollingRunId,
              system: {
                id: sourceSystemId,
                name: sourceSystemId,
                connectionType: 'api',
              },
              entity: {
                id: entityId,
                name: entityId,
                schema: {},
              },
              syncRunId: claim.id,
              failureName: 'Matrix polling failed',
              emptySnapshotMessage: 'Matrix polling was empty',
              loadRecords: async () => records,
            });
            expect(acquired).toMatchObject({
              occurrenceId: pollingRunId,
              recordCount: 1,
              state: 'SUCCESS',
            });
            const repeatedLoader = vi.fn(async () => records);
            await expect(lifecycle.acquirePolling({
              pollingRunId,
              system: {
                id: sourceSystemId,
                name: sourceSystemId,
                connectionType: 'api',
              },
              entity: {
                id: entityId,
                name: entityId,
                schema: {},
              },
              syncRunId: claim.id,
              failureName: 'Matrix polling failed',
              emptySnapshotMessage: 'Matrix polling was empty',
              loadRecords: repeatedLoader,
            })).resolves.toMatchObject({
              occurrenceId: pollingRunId,
              recordCount: 1,
              revision: acquired.revision,
              state: 'SUCCESS',
            });
            expect(repeatedLoader).not.toHaveBeenCalled();
            return {
              pollingRunId,
              reconciliation: {
                sourceSystemId,
                targetSystemId,
                entityId,
                matchedCount: 0,
                unmappedCount: 0,
                pendingManualReviewCount: 0,
                status: 'SUCCESS' as const,
                policySatisfied: true,
              },
            };
          });
          const syncOutcomes = await Promise.all([
            service.advance(syncDefinition, {
              owner: 'matrix-worker-one',
              now: new Date('2026-02-03T05:01:00.000Z'),
              processClaim,
            }),
            service.advance(syncDefinition, {
              owner: 'matrix-worker-two',
              now: new Date('2026-02-03T05:01:00.000Z'),
              processClaim,
            }),
          ]);
          expect(syncOutcomes.filter(({ status }) =>
            status === 'ACTIONS_READY')).toHaveLength(1);
          expect(syncOutcomes).toEqual(expect.arrayContaining([
            expect.objectContaining({
              status: 'ACTIONS_READY',
              processName: syncProcessName,
            }),
          ]));
          expect(processClaim).toHaveBeenCalledOnce();
          const admitted = syncOutcomes.find(({ status }) =>
            status === 'ACTIONS_READY');
          if (admitted === undefined || admitted.status !== 'ACTIONS_READY') {
            throw new Error('Expected one admitted scheduled occurrence');
          }
          const completedPolling =
            await persistence.sync.getCompletedPollingRun(
              sourceSystemId,
              entityId,
              admitted.runId,
            );
          if (completedPolling === undefined) {
            throw new Error('Expected completed polling evidence');
          }
          await persistence.execute(`
            DELETE FROM sync_logs
            WHERE polling_run_id = ?
          `, [completedPolling.pollingRunId]);
          await expect(lifecycle.acquirePolling({
            pollingRunId: completedPolling.pollingRunId,
            system: {
              id: sourceSystemId,
              name: sourceSystemId,
              connectionType: 'api',
            },
            entity: {
              id: entityId,
              name: entityId,
              schema: {},
            },
            syncRunId: admitted.runId,
            failureName: 'Matrix evidence invalid',
            emptySnapshotMessage: 'Matrix polling was empty',
            loadRecords: async () => {
              throw new Error('Completed evidence must not be reacquired');
            },
          })).rejects.toThrow(/complete snapshot evidence/u);
          const invalidated = await persistence.execute<{
            status: string;
          }>(`
            SELECT status
            FROM polling_runs
            WHERE id = ?
          `, [completedPolling.pollingRunId]);
          expect(invalidated.rows).toEqual([{ status: 'FAILED' }]);
          const failedPollingRunId = `matrix-failed-poll-${randomUUID()}`;
          await expect(lifecycle.acquirePolling({
            pollingRunId: failedPollingRunId,
            system: {
              id: sourceSystemId,
              name: sourceSystemId,
              connectionType: 'api',
            },
            entity: {
              id: entityId,
              name: entityId,
              schema: {},
            },
            syncRunId: `matrix-failed-sync-${randomUUID()}`,
            failureName: 'Matrix contribution failed',
            emptySnapshotMessage: 'Matrix polling was empty',
            loadRecords: async () => {
              throw new Error('Source pagination failed');
            },
          })).rejects.toThrow(
            'Matrix contribution failed: Source pagination failed',
          );
          const failed = await persistence.execute<{
            status: string;
            record_count: number;
            error_message: string | null;
          }>(`
            SELECT status, record_count, error_message
            FROM polling_runs
            WHERE id = ?
          `, [failedPollingRunId]);
          expect(failed.rows).toEqual([{
            status: 'FAILED',
            record_count: 0,
            error_message:
              'Matrix contribution failed: Source pagination failed',
          }]);
          const beforeRevision = await lifecycle.inspectSyncSchedule({
            processName: syncProcessName,
          });
          const revised = await lifecycle.updateSyncScheduleRecurrence({
            processName: syncProcessName,
            expectedRevision: beforeRevision.revision,
            recurrence: { type: 'hourly', minute: 30 },
            timeZone: 'UTC',
          });
          expect(revised).toMatchObject({
            activeRunId: admitted.runId,
            recurrence: { type: 'hourly', minute: 30 },
          });
          expect(revised.revision).not.toBe(beforeRevision.revision);
          await expect(lifecycle.inspectSyncSchedule({
            processName: syncProcessName,
          })).resolves.toMatchObject({
            activeRunId: admitted.runId,
            revision: revised.revision,
          });
          expect(transitionDispatches).toEqual(expect.arrayContaining([
            { mode: 'read', kind: 'inspectBootstrap' },
            { mode: 'write', kind: 'executeBootstrapOperatorCommand' },
            { mode: 'write', kind: 'acquirePolling' },
            { mode: 'read', kind: 'inspectSyncSchedule' },
          ]));
        } finally {
          try {
            await persistence.execute(
              'DELETE FROM sync_bootstrap_runs WHERE process_name = ?',
              [processName],
            );
            await persistence.execute(
              'DELETE FROM sync_schedules WHERE process_name = ?',
              [processName],
            );
          } finally {
            await closePersistenceForCase(persistence, testCase);
          }
        }
      });

    it('rejects historical Poll Run handoff and records the failure',
      async () => {
        const persistence = await openTestAppPersistence(testCase);
        const lifecycle = getAsyncEngineSyncLifecycle(persistence);
        const processName = `historical-handoff-${randomUUID()}`;
        const sourceSystemId = `historical-source-${randomUUID()}`;
        const targetSystemId = `historical-target-${randomUUID()}`;
        const entityId = `historical-entity-${randomUUID()}`;
        const definition = {
          processName,
          sourceSystem: sourceSystemId,
          eventType: 'historical.sync',
          bootstrapPolicy: 'none' as const,
          recurrence: { type: 'hourly' as const, minute: 0 },
          timeZone: 'UTC',
        };
        const service = new AsyncSyncScheduleService(persistence);
        try {
          await persistence.execute(`
            INSERT INTO systems (id, name, type)
            VALUES
              (?, ?, 'api'),
              (?, ?, 'api')
          `, [
            sourceSystemId,
            sourceSystemId,
            targetSystemId,
            targetSystemId,
          ]);
          await persistence.execute(`
            INSERT INTO entities (id, name, zod_schema)
            VALUES (?, ?, '{}')
          `, [entityId, entityId]);
          await service.register(
            definition,
            new Date('2026-02-04T03:05:00.000Z'),
          );

          const outcome = await service.advance(definition, {
            owner: 'historical-worker',
            now: new Date('2026-02-04T04:01:00.000Z'),
            processClaim: async (claim) => {
              const stalePollingRunId =
                `historical-poll-${randomUUID()}`;
              await lifecycle.acquirePolling({
                pollingRunId: stalePollingRunId,
                system: {
                  id: sourceSystemId,
                  name: sourceSystemId,
                  connectionType: 'api',
                },
                entity: {
                  id: entityId,
                  name: entityId,
                  schema: {},
                },
                syncRunId: claim.id,
                failureName: 'Historical polling failed',
                emptySnapshotMessage: 'Historical polling was empty',
                allowEmptySnapshot: true,
                loadRecords: async () => [],
              });
              await persistence.execute(`
                INSERT INTO polling_runs (
                  id, system_id, entity_id, sync_run_id, record_count,
                  status, started_at, completed_at
                ) VALUES (?, ?, ?, ?, 0, 'SUCCESS', ?, ?)
              `, [
                `current-poll-${randomUUID()}`,
                sourceSystemId,
                entityId,
                claim.id,
                '2099-02-04T04:01:01.000Z',
                '2099-02-04T04:01:02.000Z',
              ]);
              return {
                pollingRunId: stalePollingRunId,
                reconciliation: {
                  sourceSystemId,
                  targetSystemId,
                  entityId,
                  matchedCount: 0,
                  unmappedCount: 0,
                  pendingManualReviewCount: 0,
                  status: 'SUCCESS' as const,
                  policySatisfied: true,
                },
              };
            },
          });

          expect(outcome).toMatchObject({
            status: 'RETRY_RELEASED',
            processName,
          });
          const failed = await persistence.execute<{
            status: string;
            status_message: string | null;
          }>(`
            SELECT status, status_message
            FROM reconciliation_runs
            WHERE status_message LIKE '%current complete source snapshot%'
          `);
          expect(failed.rows).toEqual([{
            status: 'PARTIAL',
            status_message: expect.stringContaining(
              'current complete source snapshot',
            ),
          }]);
          expect(await persistence.execute<{ phase: string }>(`
            SELECT phase
            FROM sync_runs
            WHERE process_name = ?
          `, [processName])).toMatchObject({
            rows: [{ phase: 'PENDING_POLL' }],
          });
        } finally {
          await closePersistenceForCase(persistence, testCase);
        }
      });
  },
);

async function closePersistenceForCase(
  persistence: Awaited<ReturnType<typeof openTestAppPersistence>>,
  testCase: TestAppDatabaseCase,
): Promise<void> {
  try {
    await persistence.close();
  } finally {
    if (testCase.driver === 'sqlite') {
      rmSync(testCase.connection, { force: true });
    }
  }
}
