// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  classifyEngineSyncRunHistory,
  classifyEngineSyncSnapshotHistory,
  classifyEngineTarSyncHistory,
  classifyEngineSyncHistory,
} from '../../src/persistence/engine-sync-history-transition.js';
import {
  createAsyncEngineSyncLifecyclePersistenceEffects,
  createAsyncEngineSyncLifecycle,
  getAsyncEngineSyncLifecycle,
} from '../../src/persistence/engine-sync-lifecycle.js';
import {
  allAppDatabaseCases,
  openTestAppPersistence,
} from '../support/live-app-database.js';

const packageRoot = fileURLToPath(new URL('../..', import.meta.url));

describe('Engine Sync lifecycle persistence contract', () => {
  it('removes the legacy remote Sync statement route', () => {
    const removedFiles = [
      'src/persistence/remote-sync-persistence-statements.ts',
      'src/persistence/mysql-sync-persistence-statements.ts',
      'src/persistence/remote-sync-lifecycle-effects.ts',
    ];
    for (const relativePath of removedFiles) {
      expect(existsSync(path.join(packageRoot, relativePath))).toBe(false);
    }

    for (const relativePath of [
      'src/persistence/remote-sync-persistence.ts',
      'src/persistence/remote-app-persistence-execution-contract.ts',
      'src/persistence/remote-app-persistence-execution.ts',
      'src/persistence/remote-app-persistence.ts',
    ]) {
      const source = readFileSync(path.join(
        packageRoot,
        relativePath,
      ), 'utf8');
      expect(source).not.toContain('remote-sync-persistence-statements');
      expect(source).not.toContain('mysql-sync-persistence-statements');
      expect(source).not.toMatch(/\bremoteSyncStatements\b/u);
      expect(source).not.toMatch(/\bsyncStatements\b/u);
    }
  });

  it('keeps remote Sync orchestration free of Dialect storage knowledge', () => {
    const orchestration = readFileSync(path.join(
      packageRoot,
      'src/persistence/remote-sync-persistence.ts',
    ), 'utf8');

    expect(orchestration).not.toMatch(
      /\b(?:SELECT|INSERT|UPDATE|DELETE|CREATE TABLE|ALTER TABLE)\b/u,
    );
    expect(orchestration).not.toMatch(/\baffectedRows\b/u);
    expect(orchestration).not.toMatch(
      /\braw_payload\b|\binterface Remote.*Row\b/u,
    );
    expect(orchestration).not.toContain('./remote-values.js');
    expect(orchestration).not.toContain('sync-storage-queries');

    const executionContract = readFileSync(path.join(
      packageRoot,
      'src/persistence/remote-app-persistence-execution-contract.ts',
    ), 'utf8');
    expect(executionContract).not.toMatch(
      /\b(?:read|write)\??<Row|\bRemoteSyncPersistence.*Statement/u,
    );
    const databaseContract = executionContract.slice(
      executionContract.indexOf(
        'export interface RemoteSyncPersistenceDatabase',
      ),
      executionContract.indexOf(
        'export type RemoteAppPersistenceLogActionContext',
      ),
    );
    expect(databaseContract).not.toMatch(/\bexecute\b/u);
  });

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
