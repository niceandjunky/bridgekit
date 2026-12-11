// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  createAsyncEntityPersistenceContribution,
} from '../../src/contracts/entity-persistence.js';
import {
  getAsyncEngineIdentityState,
} from '../../src/persistence/engine-identity-state.js';
import {
  getAsyncEngineSyncLifecycle,
} from '../../src/persistence/engine-sync-lifecycle.js';
import {
  getAsyncEngineRetention,
} from '../../src/persistence/engine-retention.js';
import {
  allAppDatabaseCases,
  openTestAppPersistence,
} from '../support/live-app-database.js';

describe('Engine identity state persistence contract', () => {
  it.each(allAppDatabaseCases())(
    'preserves active mapping and projection lifecycle on $driver',
    async (testCase) => {
      const suffix = randomUUID();
      const entityId = `contract-entity-${suffix}`;
      const sourceSystemId = `system-contract-source-${suffix}`;
      const targetSystemId = `system-contract-target-${suffix}`;
      const migrationName = `contract-projections-${suffix}`;
      const persistence = await openTestAppPersistence(testCase, {
        entityPersistence: createAsyncEntityPersistenceContribution({
          migrations: [{
            name: migrationName,
            apply: (database) => database.execute(`
              CREATE TABLE IF NOT EXISTS desired_projections (
                entity_id VARCHAR(64) NOT NULL,
                internal_id VARCHAR(64) NOT NULL,
                target_system_id VARCHAR(64) NOT NULL,
                delivered_projection JSON,
                delivered_at TIMESTAMP,
                updated_at TIMESTAMP,
                polling_run_id VARCHAR(128),
                PRIMARY KEY (
                  entity_id,
                  internal_id,
                  target_system_id
                )
              )
            `),
          }],
        }),
      });
      const identity = getAsyncEngineIdentityState(persistence);

      try {
        await persistence.execute(
          'INSERT INTO entities (id, name, zod_schema) VALUES (?, ?, ?)',
          [entityId, entityId, '{}'],
        );
        await persistence.execute(
          `INSERT INTO systems (id, name, type)
           VALUES (?, ?, ?), (?, ?, ?)`,
          [
            sourceSystemId,
            sourceSystemId,
            'contract',
            targetSystemId,
            targetSystemId,
            'contract',
          ],
        );

        await identity.replaceMapping({
          entityId,
          internalId: 'canonical-a',
          systemId: sourceSystemId,
          externalId: 'source-old',
        });
        await identity.replaceMapping({
          entityId,
          internalId: 'canonical-a',
          systemId: sourceSystemId,
          externalId: 'source-current',
        });
        await expect(identity.resolveCanonicalIdentity({
          entityId,
          systemId: sourceSystemId,
          externalId: 'source-old',
        })).resolves.toBeUndefined();
        await expect(identity.resolveCanonicalIdentity({
          entityId,
          systemId: sourceSystemId,
          externalId: 'source-current',
        })).resolves.toBe('canonical-a');

        await identity.replaceMapping({
          entityId,
          internalId: 'canonical-a',
          systemId: targetSystemId,
          externalId: 'target-1',
        });
        await persistence.execute(`
          INSERT INTO desired_projections (
            entity_id, internal_id, target_system_id
          ) VALUES (?, ?, ?)
        `, [entityId, 'canonical-a', targetSystemId]);
        await identity.recordDeliveredProjection({
          entityId,
          internalId: 'canonical-a',
          targetSystemId,
          projection: { version: 1 },
        });
        await identity.replaceMapping({
          entityId,
          internalId: 'canonical-a',
          systemId: targetSystemId,
          externalId: 'target-2',
        });
        await expect(identity.loadMappedTargetState({
          entityId,
          internalId: 'canonical-a',
          targetSystemId,
        })).resolves.toEqual({
          externalId: 'target-2',
          deliveredProjection: { version: 1 },
        });

        await identity.replaceMapping({
          entityId,
          internalId: 'canonical-b',
          systemId: targetSystemId,
          externalId: 'target-2',
        });
        await expect(identity.resolveTargetMapping({
          entityId,
          internalId: 'canonical-a',
          targetSystemId,
        })).resolves.toBeUndefined();
        await expect(identity.resolveTargetMapping({
          entityId,
          internalId: 'canonical-b',
          targetSystemId,
        })).resolves.toBe('target-2');

        await identity.archiveMappingByExternalId({
          entityId,
          systemId: targetSystemId,
          externalId: 'target-2',
        });
        await expect(identity.loadMappedTargetState({
          entityId,
          internalId: 'canonical-b',
          targetSystemId,
        })).resolves.toBeUndefined();
      } finally {
        await persistence.close();
      }
    },
  );
});

describe('Engine Sync lifecycle persistence contract', () => {
  it.each(allAppDatabaseCases())(
    'preserves schedule, occurrence, revision, and Bootstrap policy on $driver',
    async (testCase) => {
      const suffix = randomUUID();
      const processName = `contract-process-${suffix}`;
      const sourceSystemId = `contract-source-${suffix}`;
      const targetSystemId = `contract-target-${suffix}`;
      const entityId = `contract-entity-${suffix}`;
      const persistence = await openTestAppPersistence(testCase);
      const lifecycle = getAsyncEngineSyncLifecycle(persistence);

      try {
        await persistence.execute(
          'INSERT INTO entities (id, name, zod_schema) VALUES (?, ?, ?)',
          [entityId, entityId, '{}'],
        );
        await persistence.execute(
          `INSERT INTO systems (id, name, type)
           VALUES (?, ?, ?), (?, ?, ?)`,
          [
            sourceSystemId,
            sourceSystemId,
            'contract',
            targetSystemId,
            targetSystemId,
            'contract',
          ],
        );
        await persistence.execute(`
          INSERT INTO sync_schedules (
            process_name, source_system, event_type, bootstrap_policy,
            recurrence, time_zone, enabled, next_due_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `, [
          processName,
          'contract-source',
          'contract.schedule',
          'none',
          '{"type":"hourly","minute":0}',
          'UTC',
          testCase.driver === 'postgres' ? false : 0,
          '2030-01-01T00:00:00.000Z',
        ]);

        const initial = await lifecycle.schedule.inspectSyncSchedule({
          processName,
          now: new Date('2026-01-01T00:00:00.000Z'),
        });
        expect(initial).toMatchObject({
          processName,
          enabled: false,
          revision: '0',
          bootstrapGate: {
            policy: 'none',
            required: false,
          },
        });

        const enabled = await lifecycle.schedule.enableSyncSchedule({
          processName,
          now: new Date('2026-01-01T00:00:00.000Z'),
        });
        expect(enabled.enabled).toBe(true);
        expect(enabled.revision).toBe('1');

        const occurrence =
          await lifecycle.schedule.requestManualSyncRun({
            processName,
            requestedAt: new Date('2026-01-01T00:30:00.000Z'),
          });
        expect(occurrence).toMatchObject({
          accepted: true,
          status: 'ACCEPTED',
          processName,
          scheduledOccurrenceAt: '2026-01-01T00:30:00.000Z',
        });

        const disabled = await lifecycle.schedule.disableSyncSchedule({
          processName,
        });
        expect(disabled.revision).toBe('2');
        await expect(
          lifecycle.schedule.updateSyncScheduleRecurrence({
            processName,
            expectedRevision: initial.revision,
            recurrence: {
              type: 'hourly',
              minute: 30,
            },
            timeZone: 'UTC',
            now: new Date('2026-01-01T00:00:00.000Z'),
          }),
        ).rejects.toMatchObject({ code: 'STALE_REVISION' });

        const bootstrapRunId = `contract-bootstrap-${suffix}`;
        const begun = await lifecycle.bootstrap.beginBootstrap({
          bootstrapRunId,
          processName,
          sourceSystemId,
          targetSystemId,
          entityId,
          syncRunId: `contract-bootstrap-run-${suffix}`,
        });
        expect(begun).toMatchObject({
          bootstrapRunId,
          processName,
          phase: 'BOOTSTRAPPING',
          schedule: {
            enabled: false,
          },
        });
      } finally {
        await persistence.close();
      }
    },
  );
});

describe('Engine retention persistence contract', () => {
  it.each(allAppDatabaseCases())(
    'keeps current records while deleting expired TAR and Sync history on $driver',
    async (testCase) => {
      const suffix = randomUUID();
      const entityId = `retention-entity-${suffix}`;
      const systemId = `retention-system-${suffix}`;
      const persistence = await openTestAppPersistence(testCase);
      const retention = getAsyncEngineRetention(persistence);

      try {
        await persistence.execute(
          'INSERT INTO entities (id, name, zod_schema) VALUES (?, ?, ?)',
          [entityId, entityId, '{}'],
        );
        await persistence.execute(
          'INSERT INTO systems (id, name, type) VALUES (?, ?, ?)',
          [systemId, systemId, 'contract'],
        );
        await persistence.execute(`
          INSERT INTO triggers (
            id, source_system, event_type, source_id, raw_payload, created_at
          ) VALUES (?, ?, ?, ?, ?, ?), (?, ?, ?, ?, ?, ?)
        `, [
          `expired-trigger-${suffix}`,
          'contract-source',
          'contract.expired',
          `expired-source-${suffix}`,
          '{}',
          '2000-01-01T00:00:00.000Z',
          `current-trigger-${suffix}`,
          'contract-source',
          'contract.current',
          `current-source-${suffix}`,
          '{}',
          '2099-01-01T00:00:00.000Z',
        ]);
        await persistence.execute(`
          INSERT INTO polling_runs (
            id, system_id, entity_id, started_at, completed_at, status
          ) VALUES (?, ?, ?, ?, ?, 'SUCCESS'), (?, ?, ?, ?, ?, 'SUCCESS')
        `, [
          `expired-poll-${suffix}`,
          systemId,
          entityId,
          '2000-01-01T00:00:00.000Z',
          '2000-01-01T00:01:00.000Z',
          `current-poll-${suffix}`,
          systemId,
          entityId,
          '2099-01-01T00:00:00.000Z',
          '2099-01-01T00:01:00.000Z',
        ]);

        await expect(retention.cleanup({
          tarRetentionDays: 30,
          syncRetentionDays: 30,
        })).resolves.toEqual({
          tarRecordsDeleted: 1,
          syncRecordsDeleted: 1,
        });

        await expect(persistence.execute<{ id: string }>(`
          SELECT id FROM triggers ORDER BY id
        `)).resolves.toMatchObject({
          rows: [{ id: `current-trigger-${suffix}` }],
        });
        await expect(persistence.execute<{ id: string }>(`
          SELECT id FROM polling_runs ORDER BY id
        `)).resolves.toMatchObject({
          rows: [{ id: `current-poll-${suffix}` }],
        });
      } finally {
        await persistence.close();
      }
    },
  );
});
