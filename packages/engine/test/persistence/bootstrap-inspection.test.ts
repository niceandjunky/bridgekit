// SPDX-License-Identifier: Apache-2.0
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import type {
  SyncBootstrapInspectionPersistence,
  SyncBootstrapRefreshProcess,
} from '../../src/contracts/sync-persistence.js';
import {
  initializeDatabase,
  openReadOnlySyncBootstrapInspection,
} from '../../src/persistence/database.js';
import {
  SyncBootstrapOperatorService,
} from '../../src/sync/bootstrap-operator.js';

const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe('SyncBootstrapOperatorService', () => {
  it('refreshes through the registered Client Project contribution', async () => {
    const database = initializeDatabase(
      ':memory:',
      undefined,
      undefined,
      {
        bootstrapRefresh: {
          processName: 'orders-to-fulfillment',
          refresh: async (input) => ({
            bootstrapRunId: input.bootstrapRunId,
            processName: 'orders-to-fulfillment',
            sourceSystemId: 'orders',
            targetSystemId: 'fulfillment',
            syncRunId: 'sync-refresh-command',
            sourcePollingRunId: 'source-new',
            targetPollingRunId: 'target-kept',
            status: 'SUCCESS',
            records: [],
            counts: {
              total: 0,
              autoMatches: 0,
              plannedCreates: 0,
              unmanaged: 0,
              pendingManualReview: 0,
            },
          }),
        },
      },
    );
    database.exec(`
      INSERT INTO sync_bootstrap_runs (
        id, process_name, source_system_id, target_system_id, entity_id,
        sync_run_id, source_polling_run_id, target_polling_run_id, status
      ) VALUES (
        'run-refresh-command', 'orders-to-fulfillment',
        'orders', 'fulfillment', 'order', 'sync-refresh-command',
        'source-old', 'target-kept', 'AWAITING_REVIEW'
      );
    `);
    const before = database.sync.inspectBootstrap({
      processName: 'orders-to-fulfillment',
    });

    const after = await database.sync.execute({
      kind: 'REFRESH_BOOTSTRAP',
      processName: 'orders-to-fulfillment',
      bootstrapRunId: 'run-refresh-command',
      expectedRevision: before.revision,
      snapshot: 'source',
    });

    expect(after).toMatchObject({
      bootstrapRunId: 'run-refresh-command',
      phase: 'AWAITING_ACTIVATION',
      sourceSnapshotId: 'source-new',
      targetSnapshotId: 'target-kept',
    });
    expect(after.revision).not.toBe(before.revision);
    database.close();
  });

  it('rejects refresh completion after a newer run starts', async () => {
    const database = initializeDatabase(
      ':memory:',
      undefined,
      undefined,
      {
        bootstrapRefresh: {
          processName: 'orders-to-fulfillment',
          refresh: async (input) => {
            database.exec(`
              INSERT INTO sync_bootstrap_runs (
                id, process_name, source_system_id, target_system_id,
                entity_id, sync_run_id, status
              ) VALUES (
                'run-newer-command', 'orders-to-fulfillment',
                'orders', 'fulfillment', 'order', 'sync-newer',
                'BOOTSTRAPPING'
              );
            `);
            return {
              bootstrapRunId: input.bootstrapRunId,
              processName: 'orders-to-fulfillment',
              sourceSystemId: 'orders',
              targetSystemId: 'fulfillment',
              syncRunId: 'sync-racing-command',
              sourcePollingRunId: 'source-new',
              targetPollingRunId: 'target-kept',
              status: 'SUCCESS' as const,
              records: [],
              counts: {
                total: 0,
                autoMatches: 0,
                plannedCreates: 0,
                unmanaged: 0,
                pendingManualReview: 0,
              },
            };
          },
        },
      },
    );
    database.exec(`
      INSERT INTO sync_bootstrap_runs (
        id, process_name, source_system_id, target_system_id, entity_id,
        sync_run_id, source_polling_run_id, target_polling_run_id, status
      ) VALUES (
        'run-racing-command', 'orders-to-fulfillment',
        'orders', 'fulfillment', 'order', 'sync-racing-command',
        'source-old', 'target-kept', 'AWAITING_REVIEW'
      );
    `);
    const before = database.sync.inspectBootstrap({
      processName: 'orders-to-fulfillment',
    });

    await expect(database.sync.execute({
      kind: 'REFRESH_BOOTSTRAP',
      processName: 'orders-to-fulfillment',
      bootstrapRunId: 'run-racing-command',
      expectedRevision: before.revision,
      snapshot: 'source',
    })).rejects.toMatchObject({ code: 'STALE_EVIDENCE' });
    expect(database.prepare(`
      SELECT source_polling_run_id
      FROM sync_bootstrap_runs
      WHERE id = 'run-racing-command'
    `).get()).toEqual({ source_polling_run_id: 'source-old' });
    database.close();
  });

  it('rejects refresh contributions with mismatched identities', async () => {
    const database = initializeDatabase(
      ':memory:',
      undefined,
      undefined,
      {
        bootstrapRefresh: {
          processName: 'orders-to-fulfillment',
          refresh: async (input) => ({
            bootstrapRunId: input.bootstrapRunId,
            processName: 'orders-to-fulfillment',
            sourceSystemId: 'other-orders',
            targetSystemId: 'fulfillment',
            syncRunId: 'sync-identity-command',
            sourcePollingRunId: 'source-new',
            targetPollingRunId: 'target-kept',
            status: 'SUCCESS',
            records: [],
            counts: {
              total: 0,
              autoMatches: 0,
              plannedCreates: 0,
              unmanaged: 0,
              pendingManualReview: 0,
            },
          }),
        },
      },
    );
    database.exec(`
      INSERT INTO sync_bootstrap_runs (
        id, process_name, source_system_id, target_system_id, entity_id,
        sync_run_id, source_polling_run_id, target_polling_run_id, status
      ) VALUES (
        'run-identity-command', 'orders-to-fulfillment',
        'orders', 'fulfillment', 'order', 'sync-identity-command',
        'source-old', 'target-kept', 'AWAITING_REVIEW'
      );
    `);
    const before = database.sync.inspectBootstrap({
      processName: 'orders-to-fulfillment',
    });

    await expect(database.sync.execute({
      kind: 'REFRESH_BOOTSTRAP',
      processName: 'orders-to-fulfillment',
      bootstrapRunId: 'run-identity-command',
      expectedRevision: before.revision,
      snapshot: 'source',
    })).rejects.toMatchObject({ code: 'CONTRIBUTION_FAILED' });
    database.close();
  });

  it('composes status for an explicitly selected Bootstrap run', () => {
    const run = {
      id: 'run-old',
      processName: 'orders-to-fulfillment',
      status: 'AWAITING_REVIEW' as const,
      syncRunId: 'sync-run-old',
      startedAt: '2026-01-09 01:00:00',
      completedAt: undefined,
      errorMessage: undefined,
      sourceSystemId: 'orders',
      targetSystemId: 'fulfillment',
      sourceSnapshotId: 'source-1',
      targetSnapshotId: 'target-1',
      scheduleWasEnabled: true,
    };
    const persistence: SyncBootstrapInspectionPersistence = {
      getBootstrapRun: (bootstrapRunId) =>
        bootstrapRunId === run.id ? run : undefined,
      getLatestBootstrapRun: () => {
        throw new Error('latest run should not be queried for explicit selection');
      },
      getBootstrapReviewCounts: () => ({
        current: 2,
        open: 1,
        resolved: 1,
      }),
      listCurrentBootstrapReviewCases: () => [],
      getSyncSchedule: () => ({
        enabled: false,
        nextDueAt: '2026-01-10 01:00:00',
      }),
      close: () => undefined,
    };

    const service = new SyncBootstrapOperatorService(persistence);

    expect(service.getStatus('orders-to-fulfillment', {
      bootstrapRunId: 'run-old',
    })).toEqual({
      bootstrapRunId: 'run-old',
      processName: 'orders-to-fulfillment',
      phase: 'AWAITING_REVIEW',
      syncRunId: 'sync-run-old',
      startedAt: '2026-01-09 01:00:00',
      completedAt: undefined,
      errorMessage: undefined,
      sourceSystemId: 'orders',
      targetSystemId: 'fulfillment',
      sourceSnapshotId: 'source-1',
      targetSnapshotId: 'target-1',
      reviewCounts: {
        current: 2,
        open: 1,
        resolved: 1,
      },
      schedule: {
        registered: true,
        enabled: false,
        nextDueAt: '2026-01-10 01:00:00',
        wasEnabledBeforeBootstrap: true,
      },
    });
  });

  it('rejects an explicit run owned by a different process', () => {
    const persistence: SyncBootstrapInspectionPersistence = {
      getBootstrapRun: () => ({
        id: 'run-other',
        processName: 'inventory-to-warehouse',
        status: 'AWAITING_REVIEW',
        syncRunId: 'sync-other',
        startedAt: '2026-01-09 01:00:00',
        completedAt: undefined,
        errorMessage: undefined,
        sourceSystemId: 'inventory',
        targetSystemId: 'warehouse',
        sourceSnapshotId: undefined,
        targetSnapshotId: undefined,
        scheduleWasEnabled: undefined,
      }),
      getLatestBootstrapRun: () => undefined,
      getBootstrapReviewCounts: () => ({
        current: 0,
        open: 0,
        resolved: 0,
      }),
      listCurrentBootstrapReviewCases: () => [],
      getSyncSchedule: () => undefined,
      close: () => undefined,
    };
    const service = new SyncBootstrapOperatorService(persistence);

    expect(() => service.getStatus('orders-to-fulfillment', {
      bootstrapRunId: 'run-other',
    })).toThrow(
      'Bootstrap run run-other belongs to inventory-to-warehouse, ' +
        'not orders-to-fulfillment',
    );
  });

  it('refreshes the latest active Bootstrap through a process contribution', async () => {
    const originalRun = {
      id: 'run-current',
      processName: 'orders-to-fulfillment',
      status: 'AWAITING_REVIEW' as const,
      syncRunId: 'sync-current',
      startedAt: '2026-01-10 01:00:00',
      completedAt: undefined,
      errorMessage: undefined,
      sourceSystemId: 'orders',
      targetSystemId: 'fulfillment',
      sourceSnapshotId: 'source-before',
      targetSnapshotId: 'target-before',
      scheduleWasEnabled: true,
    };
    const refreshedRun = {
      ...originalRun,
      status: 'AWAITING_ACTIVATION' as const,
      sourceSnapshotId: 'source-after',
    };
    let refreshed = false;
    const persistence: SyncBootstrapInspectionPersistence = {
      getBootstrapRun: (bootstrapRunId) =>
        bootstrapRunId === originalRun.id
          ? (refreshed ? refreshedRun : originalRun)
          : undefined,
      getLatestBootstrapRun: () =>
        refreshed ? refreshedRun : originalRun,
      getBootstrapReviewCounts: () => ({
        current: 1,
        open: 0,
        resolved: 1,
      }),
      listCurrentBootstrapReviewCases: () => [{
        caseId: 'case-current',
        bootstrapRunId: originalRun.id,
        systemId: 'orders',
        externalId: 'order-1',
        reason: 'EXACT_MATCH',
        outcome: 'AUTO_MATCH',
        state: 'RESOLVED',
        candidateRecordIds: ['fulfillment-1'],
        snapshotStatus: 'CURRENT',
        proposalKind: 'APPROVE_MAPPING',
      }],
      getSyncSchedule: () => undefined,
      close: () => undefined,
    };
    const process: SyncBootstrapRefreshProcess = {
      processName: originalRun.processName,
      refresh: async (input) => {
        expect(input).toEqual({
          bootstrapRunId: originalRun.id,
          snapshot: 'source',
        });
        refreshed = true;
        return {
          bootstrapRunId: originalRun.id,
          processName: originalRun.processName,
          sourceSystemId: originalRun.sourceSystemId,
          targetSystemId: originalRun.targetSystemId,
          syncRunId: 'sync-refresh',
          sourcePollingRunId: 'source-after',
          targetPollingRunId: 'target-before',
          status: 'SUCCESS',
          records: [],
          counts: {
            total: 1,
            autoMatches: 1,
            plannedCreates: 0,
            unmanaged: 0,
            pendingManualReview: 0,
          },
        };
      },
    };
    const service = new SyncBootstrapOperatorService(persistence, process);

    const result = await service.refresh(originalRun.processName, 'source');

    expect(result).toMatchObject({
      bootstrapRunId: originalRun.id,
      snapshot: 'source',
      before: {
        sourceSnapshotId: 'source-before',
        targetSnapshotId: 'target-before',
      },
      after: {
        phase: 'AWAITING_ACTIVATION',
        sourceSnapshotId: 'source-after',
        targetSnapshotId: 'target-before',
      },
      outcomes: {
        total: 1,
        autoMatches: 1,
        pendingManualReview: 0,
      },
      cases: {
        bootstrapRunId: originalRun.id,
      },
    });
  });

  it('rejects refresh for historical and activated Bootstrap runs', async () => {
    const latest = {
      id: 'run-latest',
      processName: 'orders-to-fulfillment',
      status: 'AWAITING_REVIEW' as const,
      syncRunId: 'sync-latest',
      startedAt: '2026-01-10 01:00:00',
      completedAt: undefined,
      errorMessage: undefined,
      sourceSystemId: 'orders',
      targetSystemId: 'fulfillment',
      sourceSnapshotId: 'source-new',
      targetSnapshotId: 'target-new',
      scheduleWasEnabled: true,
    };
    const historical = {
      ...latest,
      id: 'run-old',
      status: 'AWAITING_REVIEW' as const,
      syncRunId: 'sync-old',
      startedAt: '2026-01-09 01:00:00',
    };
    const process: SyncBootstrapRefreshProcess = {
      processName: latest.processName,
      refresh: async () => {
        throw new Error('historical runs must not reach the process');
      },
    };
    const persistence: SyncBootstrapInspectionPersistence = {
      getBootstrapRun: (id) => id === latest.id ? latest : historical,
      getLatestBootstrapRun: () => latest,
      getBootstrapReviewCounts: () => ({ current: 0, open: 0, resolved: 0 }),
      listCurrentBootstrapReviewCases: () => [],
      getSyncSchedule: () => undefined,
      close: () => undefined,
    };
    const service = new SyncBootstrapOperatorService(persistence, process);

    await expect(service.refresh(latest.processName, 'source', {
      bootstrapRunId: historical.id,
    })).rejects.toThrow(/not the latest/);

    const activated = {
      ...latest,
      status: 'SUCCESS' as const,
      completedAt: '2026-01-11 01:00:00',
    };
    const activatedService = new SyncBootstrapOperatorService({
      ...persistence,
      getBootstrapRun: () => activated,
      getLatestBootstrapRun: () => activated,
    }, process);
    await expect(activatedService.refresh(latest.processName, 'target'))
      .rejects.toThrow(/SUCCESS.*cannot be refreshed/);
  });
});

describe('SQLite Sync Bootstrap inspection persistence', () => {
  it('opens an existing APP Database read-only and serves operator-safe data', () => {
    const directory = mkdtempSync(path.join(
      tmpdir(),
      'bootstrap-inspection-',
    ));
    directories.push(directory);
    const databasePath = path.join(directory, 'app.db');
    const database = initializeDatabase(databasePath);
    database.prepare(`
      INSERT INTO sync_bootstrap_runs (
        id, process_name, source_system_id, target_system_id, entity_id,
        sync_run_id, status, started_at, source_polling_run_id,
        target_polling_run_id
      ) VALUES
        ('run-first', 'orders-to-fulfillment', 'orders', 'fulfillment',
         'order', 'sync-first', 'SUCCESS', '2026-01-10 01:00:00',
         'source-old', 'target-old'),
        ('run-latest', 'orders-to-fulfillment', 'orders', 'fulfillment',
         'order', 'sync-latest', 'AWAITING_REVIEW',
         '2026-01-10 01:00:00', 'source-new', 'target-new')
    `).run();
    database.prepare(`
      INSERT INTO sync_bootstrap_review_cases (
        id, bootstrap_run_id, system_id, external_id, reason,
        candidate_ids, state, required_for_activation, snapshot_status,
        proposal
      ) VALUES
        ('case-current', 'run-latest', 'orders', 'order-1', 'AMBIGUOUS',
         '["candidate-1"]', 'OPEN', 1, 'CURRENT',
         '{"kind":"REVIEW_MAPPING","payload":{"secret":"redact-me"}}'),
        ('case-stale', 'run-latest', 'orders', 'order-2', 'AMBIGUOUS',
         '[]', 'OPEN', 1, 'STALE',
         '{"kind":"REVIEW_MAPPING"}')
    `).run();
    database.prepare(`
      INSERT INTO sync_schedules (
        process_name, source_system, event_type, recurrence,
        time_zone, enabled, next_due_at
      ) VALUES ('orders-to-fulfillment', 'orders', 'sync-schedule',
        '{"type":"daily","localTime":"01:00"}', 'UTC', 1,
        '2026-01-11 01:00:00')
    `).run();
    database.close();

    const persistence = openReadOnlySyncBootstrapInspection({
      driver: 'sqlite',
      connection: databasePath,
    });
    const service = new SyncBootstrapOperatorService(persistence);

    const status = service.getStatus('orders-to-fulfillment');
    const cases = service.listCases('orders-to-fulfillment');
    persistence.close();
    persistence.close();

    expect(status.bootstrapRunId).toBe('run-latest');
    expect(status.schedule).toEqual({
      registered: true,
      enabled: true,
      nextDueAt: '2026-01-11 01:00:00',
      wasEnabledBeforeBootstrap: undefined,
    });
    expect(status.reviewCounts).toEqual({
      current: 1,
      open: 1,
      resolved: 0,
    });
    expect(cases).toEqual({
      bootstrapRunId: 'run-latest',
      cases: [{
        caseId: 'case-current',
        bootstrapRunId: 'run-latest',
        systemId: 'orders',
        externalId: 'order-1',
        reason: 'AMBIGUOUS',
        outcome: undefined,
        state: 'OPEN',
        candidateRecordIds: ['candidate-1'],
        snapshotStatus: 'CURRENT',
        proposalKind: 'REVIEW_MAPPING',
      }],
    });
    expect(JSON.stringify(cases)).not.toContain('redact-me');
    expect(() => persistence.getLatestBootstrapRun('orders-to-fulfillment'))
      .toThrow(/closed/);
  });

  it('fails actionably when the APP Database file does not exist', () => {
    const directory = mkdtempSync(path.join(
      tmpdir(),
      'bootstrap-inspection-',
    ));
    directories.push(directory);
    const databasePath = path.join(directory, 'missing.db');

    expect(() => openReadOnlySyncBootstrapInspection({
      driver: 'sqlite',
      connection: databasePath,
    })).toThrow(/Unable to open the APP Database.*missing\.db/);
  });

  it('fails actionably on malformed persisted review data', () => {
    const directory = mkdtempSync(path.join(
      tmpdir(),
      'bootstrap-inspection-',
    ));
    directories.push(directory);
    const databasePath = path.join(directory, 'app.db');
    const database = initializeDatabase(databasePath);
    database.prepare(`
      INSERT INTO sync_bootstrap_runs (
        id, process_name, source_system_id, target_system_id, entity_id,
        sync_run_id, status, started_at
      ) VALUES ('run-1', 'orders-to-fulfillment', 'orders', 'fulfillment',
        'order', 'sync-1', 'AWAITING_REVIEW', '2026-01-10 01:00:00')
    `).run();
    database.prepare(`
      INSERT INTO sync_bootstrap_review_cases (
        id, bootstrap_run_id, system_id, external_id, reason,
        candidate_ids, state, required_for_activation, snapshot_status,
        proposal
      ) VALUES ('case-bad', 'run-1', 'orders', 'order-1', 'AMBIGUOUS',
        '[]', 'OPEN', 1, 'CURRENT', 'not-json')
    `).run();
    database.close();
    const persistence = openReadOnlySyncBootstrapInspection({
      driver: 'sqlite',
      connection: databasePath,
    });
    const service = new SyncBootstrapOperatorService(persistence);

    expect(() => service.listCases('orders-to-fulfillment'))
      .toThrow(/Review case case-bad.*malformed/);
    persistence.close();
  });

  it('does not migrate or mutate an existing database when opened', () => {
    const directory = mkdtempSync(path.join(
      tmpdir(),
      'bootstrap-inspection-',
    ));
    directories.push(directory);
    const databasePath = path.join(directory, 'app.db');
    const database = new Database(databasePath);
    database.exec('CREATE TABLE marker (value TEXT NOT NULL)');
    database.close();
    const originalContents = readFileSync(databasePath);

    const persistence = openReadOnlySyncBootstrapInspection({
      driver: 'sqlite',
      connection: databasePath,
    });
    persistence.close();

    expect(readFileSync(databasePath)).toEqual(originalContents);
    const reopened = new Database(databasePath);
    const tables = reopened.prepare(`
      SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name
    `).all() as Array<{ name: string }>;
    reopened.close();
    expect(tables).toEqual([{ name: 'marker' }]);
  });
});
