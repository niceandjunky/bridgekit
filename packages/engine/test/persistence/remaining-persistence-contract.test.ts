// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  createAsyncEntityPersistenceContribution,
} from '../../src/contracts/entity-persistence.js';
import {
  classifyEngineSyncRunHistory,
  classifyEngineSyncSnapshotHistory,
  classifyEngineTarSyncHistory,
  classifyEngineSyncHistory,
  createAsyncEngineSyncLifecyclePersistenceEffects,
  createAsyncEngineSyncLifecycle,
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

describe('Engine Sync lifecycle persistence contract', () => {
  it.each([
    [{ current: true }, 'CURRENT', true],
    [{ failedRecoverable: true }, 'FAILED_RECOVERABLE', true],
    [{ historical: true }, 'HISTORICAL', false],
    [{ activeReview: true }, 'ACTIVE_REVIEW', true],
    [{ activating: true }, 'ACTIVATING', true],
    [{ successful: true }, 'SUCCESSFUL', true],
    [
      { historical: true, activeReview: true },
      'ACTIVE_REVIEW',
      true,
    ],
    [
      { current: true, failedRecoverable: true },
      'FAILED_RECOVERABLE',
      true,
    ],
  ] as const)(
    'classifies %j as %s history',
    (facts, classification, protectedHistory) => {
      expect(classifyEngineSyncHistory(facts)).toEqual({
        classification,
        protected: protectedHistory,
      });
    },
  );

  it('classifies Adapter evidence through one Sync lifecycle policy', () => {
    expect(classifyEngineTarSyncHistory({
      hasactivebootstrapreview: 1,
      hasbootstrapevidence: 1,
    })).toEqual({
      classification: 'ACTIVE_REVIEW',
      protected: true,
    });
    expect(classifyEngineSyncSnapshotHistory({
      hasnewersuccessfulsnapshot: 1,
      hasbootstrapevidence: 1,
      hassuccessfulbootstrap: 1,
    })).toEqual({
      classification: 'SUCCESSFUL',
      protected: true,
    });
    expect(classifyEngineSyncRunHistory({
      hasbootstrapevidence: 1,
      hasfailedbootstrap: 1,
    })).toEqual({
      classification: 'FAILED_RECOVERABLE',
      protected: true,
    });
  });

  it('constructs the lifecycle facade from semantic persistence effects',
    async () => {
      const sqlite = allAppDatabaseCases().find(({ driver }) =>
        driver === 'sqlite'
      );
      if (sqlite === undefined) {
        throw new Error('SQLite Sync contract fixture was not configured');
      }
      const persistence = await openTestAppPersistence(sqlite);
      try {
        const lifecycle = createAsyncEngineSyncLifecycle({
          effects:
            createAsyncEngineSyncLifecyclePersistenceEffects(persistence.sync),
        });

        await expect(lifecycle.requestManualSyncRun({
          processName: 'missing-effects-schedule',
        })).resolves.toEqual({
          accepted: false,
          status: 'REJECTED',
          processName: 'missing-effects-schedule',
          reason: 'SCHEDULE_NOT_REGISTERED',
        });
      } finally {
        await persistence.close();
      }
    });

  it.each(allAppDatabaseCases())(
    'preserves schedule, occurrence, revision, and Bootstrap policy on $driver',
    async (testCase) => {
      const suffix = randomUUID();
      const processName = `contract-process-${suffix}`;
      const sourceSystemId = `contract-source-${suffix}`;
      const targetSystemId = `contract-target-${suffix}`;
      const entityId = `contract-entity-${suffix}`;
      const persistence = await openTestAppPersistence(testCase, {
        syncContributions: {
          bootstrapActivation: {
            processName,
            contribute: () => {
              throw new Error('contract activation contribution failed');
            },
          },
        },
      });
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
        await persistence.execute(`
          INSERT INTO polling_runs (
            id, system_id, entity_id, completed_at, record_count, status
          ) VALUES
            (?, ?, ?, ?, 0, 'SUCCESS'),
            (?, ?, ?, ?, 0, 'SUCCESS')
        `, [
          `contract-source-poll-${suffix}`,
          sourceSystemId,
          entityId,
          '2026-01-01T00:00:00.000Z',
          `contract-target-poll-${suffix}`,
          targetSystemId,
          entityId,
          '2026-01-01T00:00:00.000Z',
        ]);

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
        await expect(lifecycle.executeBootstrapOperatorCommand({
          kind: 'ACTIVATE',
          processName,
          bootstrapRunId,
          expectedRevision: completed.revision,
          expectedSourcePollingRunId: `stale-source-poll-${suffix}`,
          expectedTargetPollingRunId: `contract-target-poll-${suffix}`,
          reviewer: 'contract-reviewer',
          reason: 'characterize stale evidence rejection',
          maximumSnapshotAgeMs: 60_000,
          now: new Date('2026-01-01T00:00:00.000Z'),
        })).rejects.toMatchObject({ code: 'STALE_EVIDENCE' });
        await expect(lifecycle.inspectBootstrap({
          processName,
          bootstrapRunId,
        })).resolves.toMatchObject({
          phase: 'AWAITING_ACTIVATION',
          revision: completed.revision,
        });
        await expect(lifecycle.executeBootstrapOperatorCommand({
          kind: 'ACTIVATE',
          processName,
          bootstrapRunId,
          expectedRevision: completed.revision,
          expectedSourcePollingRunId: `contract-source-poll-${suffix}`,
          expectedTargetPollingRunId: `contract-target-poll-${suffix}`,
          reviewer: 'contract-reviewer',
          reason: 'characterize contribution rollback',
          maximumSnapshotAgeMs: Number.MAX_SAFE_INTEGER,
          now: new Date('2026-01-01T00:00:00.000Z'),
        })).rejects.toMatchObject({ code: 'CONTRIBUTION_FAILED' });
        await expect(lifecycle.inspectBootstrap({
          processName,
          bootstrapRunId,
        })).resolves.toMatchObject({
          phase: 'FAILED',
          errorMessage:
            'Bootstrap activation contribution failed for ' + processName,
        });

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
    const protectedHistory = classifyEngineSyncHistory({
      activeReview: true,
    });
    expect(selectEngineTarRetentionIds([{
      id: 'tar-delete',
      expired: true,
      haspendingdelivery: false,
      syncHistory: protectedHistory,
    }])).toEqual([]);
    expect(selectEngineTarRetentionIds([{
      id: 'tar-delete',
      expired: true,
      haspendingdelivery: false,
      syncHistory: classifyEngineSyncHistory({ historical: true }),
    }])).toEqual(['tar-delete']);
    expect(selectEngineSyncSnapshotRetentionIds([{
      id: 'snapshot-protected',
      expired: true,
      isrunning: false,
      hasnewersuccessfulsnapshot: true,
      syncHistory: protectedHistory,
    }])).toEqual([]);
    expect(selectEngineSyncSnapshotRetentionIds([{
      id: 'snapshot-delete',
      expired: true,
      isrunning: false,
      hasnewersuccessfulsnapshot: true,
      syncHistory: classifyEngineSyncHistory({ historical: true }),
    }])).toEqual(['snapshot-delete']);
    expect(selectEngineSyncRunRetentionIds([{
      id: 'run-protected',
      expired: true,
      syncHistory: protectedHistory,
    }])).toEqual([]);
    expect(selectEngineSyncRunRetentionIds([{
      id: 'run-delete',
      expired: true,
      syncHistory: classifyEngineSyncHistory({ historical: true }),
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
          `failed-bootstrap-trigger-${suffix}`,
          'contract-source',
          'contract.failed-bootstrap',
          `failed-bootstrap-source-${suffix}`,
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
            id, process_name, scheduled_occurrence_at, trigger_id, completed_at
          ) VALUES
            (?, ?, ?, ?, NULL),
            (?, ?, ?, ?, ?)
        `, [
          `active-run-${suffix}`,
          `retention-process-${suffix}`,
          '2000-01-01T00:00:00.000Z',
          `active-trigger-${suffix}`,
          `failed-bootstrap-run-${suffix}`,
          `retention-process-${suffix}`,
          '2000-01-01T01:00:00.000Z',
          `failed-bootstrap-trigger-${suffix}`,
          '2000-01-01T01:30:00.000Z',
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
          `failed-bootstrap-poll-${suffix}`,
          systemId,
          entityId,
          `2000-01-01T01:00:00.000Z`,
          '2000-01-01T01:01:00.000Z',
        ]);
        await persistence.execute(`
          UPDATE polling_runs
          SET sync_run_id = ?
          WHERE id = ?
        `, [
          `failed-bootstrap-run-${suffix}`,
          `failed-bootstrap-poll-${suffix}`,
        ]);
        await persistence.execute(`
          INSERT INTO sync_bootstrap_runs (
            id, process_name, source_system_id, target_system_id, entity_id,
            sync_run_id, source_polling_run_id, status, error_message
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 'FAILED', ?)
        `, [
          `failed-bootstrap-${suffix}`,
          `retention-process-${suffix}`,
          systemId,
          systemId,
          entityId,
          `failed-bootstrap-run-${suffix}`,
          `failed-bootstrap-poll-${suffix}`,
          'recoverable Bootstrap failure',
        ]);
        const protectedBootstrapStatuses = [
          'AWAITING_START',
          'BOOTSTRAPPING',
          'AWAITING_REVIEW',
          'AWAITING_ACTIVATION',
          'SUCCESS',
        ] as const;
        const protectedTriggerIds = [
          `failed-bootstrap-trigger-${suffix}`,
        ];
        const protectedPollingIds = [
          `failed-bootstrap-poll-${suffix}`,
        ];
        for (const [index, status] of protectedBootstrapStatuses.entries()) {
          const occurrenceAt =
            `2000-01-02T0${index + 1}:00:00.000Z`;
          const triggerId =
            `${status.toLowerCase()}-trigger-${suffix}`;
          const runId = `${status.toLowerCase()}-run-${suffix}`;
          const pollingRunId =
            `${status.toLowerCase()}-poll-${suffix}`;
          protectedTriggerIds.push(triggerId);
          await persistence.execute(`
            INSERT INTO triggers (
              id, source_system, event_type, source_id, raw_payload, created_at
            ) VALUES (?, ?, ?, ?, '{}', ?)
          `, [
            triggerId,
            'contract-source',
            `contract.${status.toLowerCase()}`,
            `${status.toLowerCase()}-source-${suffix}`,
            '2000-01-02T00:00:00.000Z',
          ]);
          await persistence.execute(`
            INSERT INTO sync_runs (
              id, process_name, scheduled_occurrence_at, trigger_id,
              completed_at
            ) VALUES (?, ?, ?, ?, ?)
          `, [
            runId,
            `retention-process-${suffix}`,
            occurrenceAt,
            triggerId,
            '2000-01-02T01:30:00.000Z',
          ]);
          if (status !== 'AWAITING_START') {
            protectedPollingIds.push(pollingRunId);
            await persistence.execute(`
              INSERT INTO polling_runs (
                id, system_id, entity_id, sync_run_id, started_at,
                completed_at, status
              ) VALUES (?, ?, ?, ?, ?, ?, 'SUCCESS')
            `, [
              pollingRunId,
              systemId,
              entityId,
              runId,
              occurrenceAt,
              '2000-01-02T01:01:00.000Z',
            ]);
          }
          await persistence.execute(`
            INSERT INTO sync_bootstrap_runs (
              id, process_name, source_system_id, target_system_id, entity_id,
              sync_run_id, source_polling_run_id, status
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          `, [
            `${status.toLowerCase()}-bootstrap-${suffix}`,
            `retention-process-${suffix}`,
            systemId,
            systemId,
            entityId,
            runId,
            status === 'AWAITING_START' ? null : pollingRunId,
            status,
          ]);
        }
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
          WHERE id IN (?, ?, ?, ?, ?)
          ORDER BY id
        `, [
          `expired-trigger-${suffix}`,
          `current-trigger-${suffix}`,
          `pending-trigger-${suffix}`,
          `active-trigger-${suffix}`,
          `failed-bootstrap-trigger-${suffix}`,
        ])).resolves.toMatchObject({
          rows: [
            { id: `active-trigger-${suffix}` },
            { id: `current-trigger-${suffix}` },
            { id: `failed-bootstrap-trigger-${suffix}` },
            { id: `pending-trigger-${suffix}` },
          ],
        });
        await expect(persistence.execute<{ id: string }>(`
          SELECT id
          FROM polling_runs
          WHERE id IN (?, ?, ?, ?, ?)
          ORDER BY id
        `, [
          `expired-poll-${suffix}`,
          `current-poll-${suffix}`,
          `review-poll-${suffix}`,
          `desired-poll-${suffix}`,
          `failed-bootstrap-poll-${suffix}`,
        ])).resolves.toMatchObject({
          rows: [
            { id: `current-poll-${suffix}` },
            { id: `desired-poll-${suffix}` },
            { id: `failed-bootstrap-poll-${suffix}` },
            { id: `review-poll-${suffix}` },
          ],
        });
        const protectedTriggerPlaceholders =
          protectedTriggerIds.map(() => '?').join(', ');
        const retainedTriggers = await persistence.execute<{ id: string }>(`
          SELECT id
          FROM triggers
          WHERE id IN (${protectedTriggerPlaceholders})
        `, protectedTriggerIds);
        expect(retainedTriggers.rows.map(({ id }) => id).sort()).toEqual(
          [...protectedTriggerIds].sort(),
        );
        const protectedPollingPlaceholders =
          protectedPollingIds.map(() => '?').join(', ');
        const retainedSnapshots = await persistence.execute<{ id: string }>(`
          SELECT id
          FROM polling_runs
          WHERE id IN (${protectedPollingPlaceholders})
        `, protectedPollingIds);
        expect(retainedSnapshots.rows.map(({ id }) => id).sort()).toEqual(
          [...protectedPollingIds].sort(),
        );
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
