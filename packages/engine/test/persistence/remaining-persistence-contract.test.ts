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
  selectEngineSyncRunRetentionIds,
  selectEngineSyncSnapshotRetentionIds,
  selectEngineTarRetentionIds,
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
              CREATE TABLE desired_projections (
                entity_id VARCHAR(64) NOT NULL,
                internal_id VARCHAR(64) NOT NULL,
                source_system_id VARCHAR(64) NOT NULL,
                source_external_id VARCHAR(64) NOT NULL,
                target_system_id VARCHAR(64) NOT NULL,
                projection JSON NOT NULL,
                source_present BOOLEAN NOT NULL,
                delivered_projection JSON,
                delivered_at TIMESTAMP,
                updated_at TIMESTAMP,
                polling_run_id VARCHAR(128),
                source_version_kind VARCHAR(32),
                source_version VARCHAR(128),
                desire_generation INTEGER,
                PRIMARY KEY (
                  entity_id,
                  source_system_id,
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
            entity_id, internal_id, source_system_id, source_external_id,
            target_system_id, projection, source_present
          ) VALUES (?, ?, ?, ?, ?, ?, ?)
        `, [
          entityId,
          'canonical-a',
          sourceSystemId,
          'source-current',
          targetSystemId,
          '{"version":1}',
          1,
        ]);
        await identity.recordDeliveredProjection({
          entityId,
          internalId: 'canonical-a',
          targetSystemId,
          projection: { version: 1 },
        });
        const delivered = await persistence.execute<{
          delivered_at: string | Date;
        }>(`
          SELECT delivered_at
          FROM desired_projections
          WHERE entity_id = ? AND internal_id = ?
            AND target_system_id = ?
        `, [entityId, 'canonical-a', targetSystemId]);
        await identity.updateDesiredProjection({
          entityId,
          internalId: 'canonical-a',
          sourceSystemId,
          sourceExternalId: 'source-current',
          targetSystemId,
          projection: { version: 2 },
          sourcePresent: true,
          pollingRunId: `poll-${suffix}`,
          desireGeneration: 2,
        });
        const preserved = await persistence.execute<{
          delivered_at: string | Date;
        }>(`
          SELECT delivered_at
          FROM desired_projections
          WHERE entity_id = ? AND internal_id = ?
            AND target_system_id = ?
        `, [entityId, 'canonical-a', targetSystemId]);
        expect(preserved.rows).toEqual(delivered.rows);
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
          internalId: 'canonical-a',
          systemId: targetSystemId,
          externalId: 'target-1',
        });
        await expect(identity.loadMappedTargetState({
          entityId,
          internalId: 'canonical-a',
          targetSystemId,
        })).resolves.toEqual({
          externalId: 'target-1',
          deliveredProjection: { version: 1 },
        });
        await identity.replaceMapping({
          entityId,
          internalId: 'canonical-a',
          systemId: targetSystemId,
          externalId: 'target-2',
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
        await persistence.execute(
          'DROP TABLE IF EXISTS desired_projections',
        );
        await persistence.execute(
          'DELETE FROM _entity_schema_version WHERE name = ?',
          [migrationName],
        );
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

        const initial = await lifecycle.inspectSyncSchedule({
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

        const enabled = await lifecycle.enableSyncSchedule({
          processName,
          now: new Date('2026-01-01T00:00:00.000Z'),
        });
        expect(enabled.enabled).toBe(true);
        expect(enabled.revision).toBe('1');

        const occurrence =
          await lifecycle.requestManualSyncRun({
            processName,
            requestedAt: new Date('2026-01-01T00:30:00.000Z'),
          });
        expect(occurrence).toMatchObject({
          accepted: true,
          status: 'ACCEPTED',
          processName,
          scheduledOccurrenceAt: '2026-01-01T00:30:00.000Z',
        });

        const disabled = await lifecycle.disableSyncSchedule({
          processName,
        });
        expect(disabled.revision).toBe('2');
        await expect(
          lifecycle.updateSyncScheduleRecurrence({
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
        const begun = await lifecycle.beginBootstrap({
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

        await expect(lifecycle.completeBootstrap({
          processName,
          bootstrapRunId,
          expectedRevision: begun.revision,
          report: {
            bootstrapRunId,
            processName: `${processName}-mismatch`,
            sourceSystemId,
            targetSystemId,
            syncRunId: `contract-bootstrap-run-${suffix}`,
            sourcePollingRunId: `contract-source-poll-${suffix}`,
            targetPollingRunId: `contract-target-poll-${suffix}`,
            status: 'SUCCESS',
            records: [],
            counts: {
              total: 0,
              autoMatches: 0,
              plannedCreates: 0,
              unmanaged: 0,
              pendingManualReview: 0,
            },
          },
        })).rejects.toMatchObject({ code: 'CONTRIBUTION_FAILED' });
        await expect(lifecycle.inspectBootstrap({
          processName,
          bootstrapRunId,
        })).resolves.toMatchObject({
          phase: 'BOOTSTRAPPING',
          revision: begun.revision,
        });

        const completed = await lifecycle.completeBootstrap({
          processName,
          bootstrapRunId,
          expectedRevision: begun.revision,
          report: {
            bootstrapRunId,
            processName,
            sourceSystemId,
            targetSystemId,
            syncRunId: `contract-bootstrap-run-${suffix}`,
            sourcePollingRunId: `contract-source-poll-${suffix}`,
            targetPollingRunId: `contract-target-poll-${suffix}`,
            status: 'SUCCESS',
            records: [],
            counts: {
              total: 0,
              autoMatches: 0,
              plannedCreates: 0,
              unmanaged: 0,
              pendingManualReview: 0,
            },
          },
        });
        expect(completed).toMatchObject({
          bootstrapRunId,
          phase: 'AWAITING_ACTIVATION',
        });
        expect(completed.revision).not.toBe(begun.revision);
        await expect(lifecycle.failBootstrap({
          processName,
          bootstrapRunId,
          expectedRevision: begun.revision,
          message: 'stale completion retry',
        })).rejects.toMatchObject({ code: 'STALE_REVISION' });

        const processTriggerId = `contract-process-evidence-${suffix}`;
        await persistence.execute(`
          INSERT INTO triggers (
            id, source_system, event_type, source_id, raw_payload
          ) VALUES (?, ?, ?, ?, ?)
        `, [
          processTriggerId,
          'contract-source',
          'contract.process',
          `contract-process-source-${suffix}`,
          JSON.stringify({
            processName,
            syncRunId: `contract-evidence-run-${suffix}`,
            status: 'COMPLETE',
            recordCount: 2,
            reviewCount: 1,
          }),
        ]);
        await expect(
          lifecycle.getSyncProcessContributionEvidence(
            processTriggerId,
          ),
        ).resolves.toEqual({
          transactionId: processTriggerId,
          processName,
          syncRunId: `contract-evidence-run-${suffix}`,
          state: 'COMPLETE',
          recordCount: 2,
          reviewCount: 1,
        });

        const reconciliationRunId =
          `contract-reconciliation-${suffix}`;
        await persistence.execute(`
          INSERT INTO reconciliation_runs (
            id, source_system_id, target_system_id, entity_id, status,
            completed_at, matched_count, unmapped_count,
            pending_manual_review_count, policy_satisfied
          ) VALUES (?, ?, ?, ?, 'SUCCESS', ?, 2, 1, 0, ?)
        `, [
          reconciliationRunId,
          sourceSystemId,
          targetSystemId,
          entityId,
          '2026-01-01T00:00:00.000Z',
          testCase.driver === 'postgres' ? true : 1,
        ]);
        await expect(
          lifecycle.getReconciliationContributionEvidence(
            reconciliationRunId,
          ),
        ).resolves.toEqual({
          reconciliationRunId,
          state: 'SUCCESS',
          matchedCount: 2,
          unmappedCount: 1,
          pendingManualReviewCount: 0,
          policySatisfied: true,
        });
      } finally {
        await persistence.close();
      }
    },
  );
});

describe('Engine retention persistence contract', () => {
  it('selects PostgreSQL rows with lowercase unquoted aliases', () => {
    expect(selectEngineTarRetentionIds([{
      id: 'tar-delete',
      expired: true,
      haspendingdelivery: false,
      hasactiverun: false,
      hasprotectedsynchistory: false,
    }])).toEqual(['tar-delete']);
    expect(selectEngineSyncSnapshotRetentionIds([{
      id: 'snapshot-delete',
      expired: true,
      isrunning: false,
      hasnewersuccessfulsnapshot: true,
      haspendingdelivery: false,
      hasactiverun: false,
      hasopenreview: false,
      hasbootstrapevidence: false,
      hasopenbootstrapreview: false,
      hasactiveschedule: false,
      hasdesiredprojectionreference: false,
    }])).toEqual(['snapshot-delete']);
    expect(selectEngineSyncRunRetentionIds([{
      id: 'run-delete',
      expired: true,
      hasactiveschedule: false,
      hassnapshot: false,
      haspendingdelivery: false,
      hasbootstrapevidence: false,
    }])).toEqual(['run-delete']);
  });

  it.each(allAppDatabaseCases())(
    'uses an exclusive cutoff and protects ineligible work on $driver',
    async (testCase) => {
      const suffix = randomUUID();
      const entityId = `retention-boundary-entity-${suffix}`;
      const systemId = `retention-boundary-system-${suffix}`;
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
          ) VALUES
            (?, ?, ?, ?, '{}', ?),
            (?, ?, ?, ?, '{}', ?),
            (?, ?, ?, ?, '{}', ?),
            (?, ?, ?, ?, '{}', ?),
            (?, ?, ?, ?, '{}', ?)
        `, [
          `boundary-trigger-${suffix}`,
          'contract-source',
          `boundary-event-${suffix}`,
          `boundary-source-${suffix}`,
          '2001-01-01T00:00:00.000Z',
          `before-trigger-${suffix}`,
          'contract-source',
          `before-event-${suffix}`,
          `before-source-${suffix}`,
          '2000-12-31T23:59:59.999Z',
          `pending-trigger-${suffix}`,
          'contract-source',
          `pending-event-${suffix}`,
          `pending-source-${suffix}`,
          '2000-12-31T00:00:00.000Z',
          `processing-trigger-${suffix}`,
          'contract-source',
          `processing-event-${suffix}`,
          `processing-source-${suffix}`,
          '2000-12-30T00:00:00.000Z',
          `active-trigger-${suffix}`,
          'contract-source',
          `active-event-${suffix}`,
          `active-source-${suffix}`,
          '2000-12-29T00:00:00.000Z',
        ]);
        await persistence.execute(`
          INSERT INTO actions (
            id, transaction_id, action_index, target_system,
            transformed_payload, status
          ) VALUES
            (?, ?, 0, 'contract-target', '{}', 'PENDING'),
            (?, ?, 0, 'contract-target', '{}', 'PROCESSING')
        `, [
          `pending-action-${suffix}`,
          `pending-trigger-${suffix}`,
          `processing-action-${suffix}`,
          `processing-trigger-${suffix}`,
        ]);
        await persistence.execute(`
          INSERT INTO sync_schedules (
            process_name, source_system, event_type, recurrence, time_zone,
            next_due_at
          ) VALUES (?, ?, ?, ?, ?, ?)
        `, [
          `boundary-process-${suffix}`,
          'contract-source',
          'contract.boundary',
          '{"type":"hourly","minute":0}',
          'UTC',
          '2099-01-01T00:00:00.000Z',
        ]);
        await persistence.execute(`
          INSERT INTO sync_runs (
            id, process_name, scheduled_occurrence_at, trigger_id, completed_at
          ) VALUES
            (?, ?, ?, ?, ?),
            (?, ?, ?, ?, ?),
            (?, ?, ?, ?, NULL)
        `, [
          `pending-run-${suffix}`,
          `boundary-process-${suffix}`,
          '2000-12-31T00:00:00.000Z',
          `pending-trigger-${suffix}`,
          '2000-12-31T00:01:00.000Z',
          `processing-run-${suffix}`,
          `boundary-process-${suffix}`,
          '2000-12-30T00:00:00.000Z',
          `processing-trigger-${suffix}`,
          '2000-12-30T00:01:00.000Z',
          `active-run-${suffix}`,
          `boundary-process-${suffix}`,
          '2000-12-29T00:00:00.000Z',
          `active-trigger-${suffix}`,
        ]);
        await persistence.execute(`
          INSERT INTO polling_runs (
            id, system_id, entity_id, sync_run_id,
            started_at, completed_at, status
          ) VALUES
            (?, ?, ?, NULL, ?, ?, 'SUCCESS'),
            (?, ?, ?, NULL, ?, ?, 'SUCCESS'),
            (?, ?, ?, ?, ?, ?, 'SUCCESS'),
            (?, ?, ?, ?, ?, ?, 'SUCCESS'),
            (?, ?, ?, ?, ?, ?, 'SUCCESS'),
            (?, ?, ?, NULL, ?, ?, 'SUCCESS')
        `, [
          `boundary-poll-${suffix}`,
          systemId,
          entityId,
          '2001-01-01T00:00:00.000Z',
          '2001-01-01T00:00:00.000Z',
          `before-poll-${suffix}`,
          systemId,
          entityId,
          '2000-12-31T23:59:59.999Z',
          '2000-12-31T23:59:59.999Z',
          `pending-poll-${suffix}`,
          systemId,
          entityId,
          `pending-run-${suffix}`,
          '2000-12-31T00:00:00.000Z',
          '2000-12-31T00:01:00.000Z',
          `processing-poll-${suffix}`,
          systemId,
          entityId,
          `processing-run-${suffix}`,
          '2000-12-30T00:00:00.000Z',
          '2000-12-30T00:01:00.000Z',
          `active-poll-${suffix}`,
          systemId,
          entityId,
          `active-run-${suffix}`,
          '2000-12-29T00:00:00.000Z',
          '2000-12-29T00:01:00.000Z',
          `latest-poll-${suffix}`,
          systemId,
          entityId,
          '2001-01-02T00:00:00.000Z',
          '2001-01-02T00:00:00.000Z',
        ]);

        await expect(retention.cleanup({
          tarRetentionDays: 30,
          syncRetentionDays: 30,
          referenceTime: '2001-01-31T00:00:00.000Z',
        })).resolves.toEqual({
          tarRecordsDeleted: 1,
          syncRecordsDeleted: 1,
        });

        await expect(persistence.execute<{ id: string }>(`
          SELECT id
          FROM triggers
          WHERE id IN (?, ?, ?, ?, ?)
          ORDER BY id
        `, [
          `boundary-trigger-${suffix}`,
          `before-trigger-${suffix}`,
          `pending-trigger-${suffix}`,
          `processing-trigger-${suffix}`,
          `active-trigger-${suffix}`,
        ])).resolves.toMatchObject({
          rows: [
            { id: `active-trigger-${suffix}` },
            { id: `boundary-trigger-${suffix}` },
            { id: `pending-trigger-${suffix}` },
            { id: `processing-trigger-${suffix}` },
          ],
        });
        await expect(persistence.execute<{ id: string }>(`
          SELECT id
          FROM polling_runs
          WHERE id IN (?, ?, ?, ?, ?, ?)
          ORDER BY id
        `, [
          `boundary-poll-${suffix}`,
          `before-poll-${suffix}`,
          `pending-poll-${suffix}`,
          `processing-poll-${suffix}`,
          `active-poll-${suffix}`,
          `latest-poll-${suffix}`,
        ])).resolves.toMatchObject({
          rows: [
            { id: `active-poll-${suffix}` },
            { id: `boundary-poll-${suffix}` },
            { id: `latest-poll-${suffix}` },
            { id: `pending-poll-${suffix}` },
            { id: `processing-poll-${suffix}` },
          ],
        });
      } finally {
        await persistence.close();
      }
    },
  );

  it.each(allAppDatabaseCases())(
    'keeps current records while deleting expired TAR and Sync history on $driver',
    async (testCase) => {
      const suffix = randomUUID();
      const entityId = `retention-entity-${suffix}`;
      const systemId = `retention-system-${suffix}`;
      const migrationName = `retention-projections-${suffix}`;
      const persistence = await openTestAppPersistence(testCase, {
        entityPersistence: createAsyncEntityPersistenceContribution({
          migrations: [{
            name: migrationName,
            apply: (database) => database.execute(`
              CREATE TABLE desired_projections (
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
          ) VALUES
            (?, ?, ?, ?, ?, ?),
            (?, ?, ?, ?, ?, ?),
            (?, ?, ?, ?, ?, ?),
            (?, ?, ?, ?, ?, ?)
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
          `pending-trigger-${suffix}`,
          'contract-source',
          'contract.pending',
          `pending-source-${suffix}`,
          '{}',
          '2000-01-01T00:00:00.000Z',
          `active-trigger-${suffix}`,
          'contract-source',
          'contract.active',
          `active-source-${suffix}`,
          '{}',
          '2000-01-01T00:00:00.000Z',
        ]);
        await persistence.execute(`
          INSERT INTO actions (
            id, transaction_id, action_index, target_system,
            transformed_payload, status
          ) VALUES (?, ?, 0, 'contract-target', '{}', 'PENDING')
        `, [
          `pending-action-${suffix}`,
          `pending-trigger-${suffix}`,
        ]);
        await persistence.execute(`
          INSERT INTO sync_schedules (
            process_name, source_system, event_type, recurrence, time_zone,
            next_due_at
          ) VALUES (?, ?, ?, ?, ?, ?)
        `, [
          `retention-process-${suffix}`,
          'contract-source',
          'contract.retention',
          '{"type":"hourly","minute":0}',
          'UTC',
          '2099-01-01T00:00:00.000Z',
        ]);
        await persistence.execute(`
          INSERT INTO sync_runs (
            id, process_name, scheduled_occurrence_at, trigger_id
          ) VALUES (?, ?, ?, ?)
        `, [
          `active-run-${suffix}`,
          `retention-process-${suffix}`,
          '2000-01-01T00:00:00.000Z',
          `active-trigger-${suffix}`,
        ]);
        await persistence.execute(`
          UPDATE sync_schedules
          SET active_run_id = ?
          WHERE process_name = ?
        `, [
          `active-run-${suffix}`,
          `retention-process-${suffix}`,
        ]);
        await persistence.execute(`
          INSERT INTO polling_runs (
            id, system_id, entity_id, started_at, completed_at, status
          ) VALUES
            (?, ?, ?, ?, ?, 'SUCCESS'),
            (?, ?, ?, ?, ?, 'SUCCESS'),
            (?, ?, ?, ?, ?, 'SUCCESS'),
            (?, ?, ?, ?, ?, 'SUCCESS')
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
          `review-poll-${suffix}`,
          systemId,
          entityId,
          '2000-01-01T00:00:00.000Z',
          '2000-01-01T00:01:00.000Z',
          `desired-poll-${suffix}`,
          systemId,
          entityId,
          '2000-01-01T00:00:00.000Z',
          '2000-01-01T00:01:00.000Z',
        ]);
        await persistence.execute(`
          INSERT INTO sync_logs (
            id, system_id, entity_id, external_id, identity_projection,
            transfer_projection, source_representation, sync_run_id,
            polling_run_id, reconciliation_state
          ) VALUES (?, ?, ?, ?, '{}', '{}', '{}', ?, ?, ?)
        `, [
          `review-log-${suffix}`,
          systemId,
          entityId,
          `review-record-${suffix}`,
          `review-run-${suffix}`,
          `review-poll-${suffix}`,
          'PENDING_MANUAL_REVIEW',
        ]);
        await persistence.execute(`
          INSERT INTO desired_projections (
            entity_id, internal_id, target_system_id, polling_run_id
          ) VALUES (?, ?, ?, ?)
        `, [
          entityId,
          `retention-internal-${suffix}`,
          systemId,
          `desired-poll-${suffix}`,
        ]);

        const cleanup = await retention.cleanup({
          tarRetentionDays: 30,
          syncRetentionDays: 30,
        });
        expect(cleanup.tarRecordsDeleted).toBeGreaterThanOrEqual(1);
        expect(cleanup.syncRecordsDeleted).toBeGreaterThanOrEqual(1);

        await expect(persistence.execute<{ id: string }>(`
          SELECT id
          FROM triggers
          WHERE id IN (?, ?, ?, ?)
          ORDER BY id
        `, [
          `expired-trigger-${suffix}`,
          `current-trigger-${suffix}`,
          `pending-trigger-${suffix}`,
          `active-trigger-${suffix}`,
        ])).resolves.toMatchObject({
          rows: [
            { id: `active-trigger-${suffix}` },
            { id: `current-trigger-${suffix}` },
            { id: `pending-trigger-${suffix}` },
          ],
        });
        await expect(persistence.execute<{ id: string }>(`
          SELECT id
          FROM polling_runs
          WHERE id IN (?, ?, ?, ?)
          ORDER BY id
        `, [
          `expired-poll-${suffix}`,
          `current-poll-${suffix}`,
          `review-poll-${suffix}`,
          `desired-poll-${suffix}`,
        ])).resolves.toMatchObject({
          rows: [
            { id: `current-poll-${suffix}` },
            { id: `desired-poll-${suffix}` },
            { id: `review-poll-${suffix}` },
          ],
        });
      } finally {
        await persistence.execute(
          'DROP TABLE IF EXISTS desired_projections',
        );
        await persistence.execute(
          'DELETE FROM _entity_schema_version WHERE name = ?',
          [migrationName],
        );
        await persistence.close();
      }
    },
  );
});
