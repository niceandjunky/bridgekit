// SPDX-License-Identifier: Apache-2.0
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import {
  SyncPersistenceCommandError,
} from '../../src/contracts/sync-persistence.js';
import {
  initializeDatabase,
  openReadOnlySyncBootstrapInspection,
} from '../../src/persistence/database.js';
import type {
  AsyncEntityPersistenceDatabase,
} from '../../src/contracts/entity-persistence.js';
import {
  createRemoteSyncPersistence,
} from '../../src/persistence/remote-sync-persistence.js';
import {
  createRemoteSyncPersistenceDatabase,
  selectRemoteAppPersistenceExecution,
} from '../../src/persistence/remote-app-persistence-execution.js';
import {
  SyncStorageOperationError,
} from '../../src/persistence/sync-storage-capabilities.js';
import {
  createLocalSyncBootstrapOperatorPersistenceGateway,
  SyncBootstrapOperatorService,
} from '../../src/sync/bootstrap-operator.js';
import type {
  SyncBootstrapOperatorCommand,
} from '../../src/sync/bootstrap-operator.js';
import type {
  SyncPersistenceModule,
  SyncBootstrapOperatorPersistence,
} from '../../src/contracts/sync-persistence.js';
import {
  allAppDatabaseCases,
  openTestAppPersistence,
  openTestReadOnlySyncPersistence,
} from '../support/live-app-database.js';

const directories: string[] = [];

function localOperator(
  persistence: SyncBootstrapOperatorPersistence,
): SyncBootstrapOperatorService {
  return new SyncBootstrapOperatorService(
    createLocalSyncBootstrapOperatorPersistenceGateway(persistence),
  );
}

function commandFailureAdapter(
  persistence: SyncPersistenceModule,
  failure: Error,
): SyncBootstrapOperatorService {
  return localOperator({
    inspectBootstrap: (input) => persistence.inspectBootstrap(input),
    executeBootstrapOperatorCommand: () => {
      throw failure;
    },
  });
}

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe('SyncBootstrapOperatorService', () => {
  it('reports Bootstrap inspection database failures with operation context',
    async () => {
      const database = {
        dialect: 'postgres' as const,
        execute: async () => {
          throw new Error('database unavailable');
        },
        transaction: vi.fn(),
      } satisfies AsyncEntityPersistenceDatabase;
      const execution = selectRemoteAppPersistenceExecution('postgres');
      const persistence = createRemoteSyncPersistence(
        createRemoteSyncPersistenceDatabase(execution, {
          database,
          transaction: (operation) => operation(database),
        }),
      );

      await expect(persistence.inspectBootstrap({
        processName: 'orders-to-fulfillment',
      })).rejects.toMatchObject({
        name: 'SyncStorageOperationError',
        operation: 'bootstrap.inspect',
        dialect: 'postgres',
      } satisfies Partial<SyncStorageOperationError>);
    });

  it('returns a tagged status outcome through the command interface',
    async () => {
    const database = initializeDatabase(':memory:');
    database.exec(`
      INSERT INTO sync_bootstrap_runs (
        id, process_name, source_system_id, target_system_id, entity_id,
        sync_run_id, status, started_at
      ) VALUES (
        'run-command', 'orders-to-fulfillment', 'orders', 'fulfillment',
        'order', 'sync-command', 'AWAITING_REVIEW',
        '2026-01-10 01:00:00'
      );
    `);
    const service = localOperator(database.sync);

    const outcome = await service.execute({
      kind: 'STATUS',
      processName: 'orders-to-fulfillment',
    });

    expect(outcome).toMatchObject({
      ok: true,
      kind: 'STATUS',
      result: {
        bootstrapRunId: 'run-command',
        phase: 'AWAITING_REVIEW',
      },
    });
    database.close();
  });

  it('routes capability requirements and closes each operator session',
    async () => {
      const database = initializeDatabase(':memory:');
      database.exec(`
        INSERT INTO sync_bootstrap_runs (
          id, process_name, source_system_id, sync_run_id, status
        ) VALUES (
          'run-gateway', 'gateway-bootstrap', 'source', 'sync-gateway',
          'AWAITING_START'
        );
      `);
      const requirements: unknown[] = [];
      let closeCount = 0;
      const service = new SyncBootstrapOperatorService({
        open: async (requirement) => {
          requirements.push(requirement);
          return {
            persistence: database.sync,
            close: () => {
              closeCount += 1;
            },
          };
        },
      });

      await expect(service.execute({
        kind: 'STATUS',
        processName: 'gateway-bootstrap',
      })).resolves.toMatchObject({ ok: true, kind: 'STATUS' });
      await expect(service.execute({
        kind: 'START',
        processName: 'gateway-bootstrap',
      })).resolves.toMatchObject({ ok: true, kind: 'START' });
      await expect(service.execute({
        kind: 'ACTIVATE',
        processName: 'gateway-bootstrap',
        input: {
          expectedSourcePollingRunId: 'source-1',
          expectedTargetPollingRunId: 'target-1',
          reviewer: 'operator@example.test',
          reason: 'activate reviewed evidence',
          maximumSnapshotAgeMs: 60_000,
        },
      })).resolves.toMatchObject({ ok: false });
      await expect(service.execute({
        kind: 'REFRESH',
        processName: 'gateway-bootstrap',
        snapshot: 'source',
      })).resolves.toMatchObject({ ok: false });

      expect(requirements).toEqual([
        { access: 'read' },
        { access: 'write' },
        {
          access: 'write',
          contribution: { kind: 'activation' },
        },
        {
          access: 'write',
          contribution: {
            kind: 'refresh',
            snapshot: 'source',
          },
        },
      ]);
      expect(closeCount).toBe(4);
      database.close();
    });

  it('keeps an operator failure primary when session cleanup also fails',
    async () => {
      const database = initializeDatabase(':memory:');
      const cleanupError = new Error('session cleanup failed');
      const service = new SyncBootstrapOperatorService({
        open: async () => ({
          persistence: database.sync,
          close: () => {
            throw cleanupError;
          },
        }),
      });

      const outcome = await service.execute({
        kind: 'STATUS',
        processName: 'missing-cleanup-run',
      });

      expect(outcome).toMatchObject({
        ok: false,
        kind: 'MISSING_RUN',
        command: 'STATUS',
        cleanupError,
      });
      database.close();
    });

  it('approves all eligible Bootstrap proposals through the command interface',
    async () => {
      const database = initializeDatabase(':memory:');
      database.exec(`
        INSERT INTO sync_bootstrap_runs (
          id, process_name, source_system_id, target_system_id, entity_id,
          sync_run_id, source_polling_run_id, target_polling_run_id,
          status
        ) VALUES (
          'run-approve-all', 'orders-to-fulfillment', 'orders',
          'fulfillment', 'order', 'sync-approve-all', 'poll-source',
          'poll-target', 'AWAITING_REVIEW'
        );
        INSERT INTO sync_bootstrap_outcomes (
          bootstrap_run_id, system_id, external_id, outcome, reason,
          candidate_ids, evidence, proposal
        ) VALUES
          (
            'run-approve-all', 'orders', 'auto-source', 'AUTO_MATCH',
            'EXACT_MATCH', '["auto-target"]', '{}',
            '{"kind":"APPROVE_MAPPING","sourceSystemRecordId":"auto-source","targetSystemRecordId":"auto-target"}'
          ),
          (
            'run-approve-all', 'fulfillment', 'auto-target', 'AUTO_MATCH',
            'EXACT_MATCH', '["auto-source"]', '{}',
            '{"kind":"APPROVE_MAPPING","sourceSystemRecordId":"auto-source","targetSystemRecordId":"auto-target"}'
          ),
          (
            'run-approve-all', 'orders', 'ambiguous-source',
            'PENDING_MANUAL_REVIEW', 'AMBIGUOUS',
            '["ambiguous-target-1","ambiguous-target-2"]', '{}',
            '{"kind":"REVIEW_MAPPING","candidateSystemRecordIds":["ambiguous-target-1","ambiguous-target-2"]}'
          );
        INSERT INTO sync_bootstrap_review_cases (
          id, bootstrap_run_id, system_id, external_id, reason,
          candidate_ids, evidence, proposal, outcome,
          required_for_activation, snapshot_status
        ) VALUES (
          'case-ambiguous', 'run-approve-all', 'orders', 'ambiguous-source',
          'AMBIGUOUS', '["ambiguous-target-1","ambiguous-target-2"]', '{}',
          '{"kind":"REVIEW_MAPPING","candidateSystemRecordIds":["ambiguous-target-1","ambiguous-target-2"]}',
          'PENDING_MANUAL_REVIEW', 1, 'CURRENT'
        );
      `);
      const service = localOperator(database.sync);

      const outcome = await service.execute({
        kind: 'APPROVE_ALL',
        processName: 'orders-to-fulfillment',
        input: {
          expectedSourcePollingRunId: 'poll-source',
          expectedTargetPollingRunId: 'poll-target',
          reviewer: 'operator@example.test',
          reason: 'accept definite proposal baseline',
        },
      } as unknown as SyncBootstrapOperatorCommand);

      expect(outcome).toMatchObject({
        ok: true,
        kind: 'APPROVE_ALL',
        result: {
          acceptedProposalGroupCount: 1,
          acceptedCounts: {
            autoMatches: 1,
            plannedCreates: 0,
            oneCandidateMappings: 0,
            unmanaged: 0,
          },
          userDecidedSkipCount: 0,
          ambiguousSkipCount: 1,
          after: {
            status: {
              bootstrapRunId: 'run-approve-all',
              phase: 'AWAITING_REVIEW',
            },
          },
        },
      });
      if (!outcome.ok || outcome.kind !== 'APPROVE_ALL') {
        throw new Error('Expected APPROVE_ALL success');
      }
      expect(outcome.result.after.cases.cases).toEqual(expect.arrayContaining([
        expect.objectContaining({
          externalId: 'auto-source',
          state: 'RESOLVED',
        }),
        expect.objectContaining({
          externalId: 'ambiguous-source',
          state: 'OPEN',
        }),
      ]));
      const repeated = await service.execute({
        kind: 'APPROVE_ALL',
        processName: 'orders-to-fulfillment',
        expectedRevision: outcome.result.after.status.revision,
        input: {
          expectedSourcePollingRunId: 'poll-source',
          expectedTargetPollingRunId: 'poll-target',
          reviewer: 'other-operator@example.test',
          reason: 'repeat accepted proposals',
        },
      });
      expect(repeated).toMatchObject({
        ok: true,
        kind: 'APPROVE_ALL',
        result: {
          reviewer: 'other-operator@example.test',
          acceptedProposalGroupCount: 0,
          acceptedCounts: {
            autoMatches: 0,
            plannedCreates: 0,
            oneCandidateMappings: 0,
            unmanaged: 0,
          },
          userDecidedSkipCount: 1,
          ambiguousSkipCount: 1,
        },
      });
      database.close();
    });

  it('tags stale Bootstrap proposal acceptance evidence', async () => {
    const database = initializeDatabase(':memory:');
    database.exec(`
      INSERT INTO sync_bootstrap_runs (
        id, process_name, source_system_id, target_system_id, entity_id,
        sync_run_id, source_polling_run_id, target_polling_run_id, status
      ) VALUES (
        'run-stale-approve-all', 'stale-approve-all', 'orders',
        'fulfillment', 'order', 'sync-stale-approve-all', 'poll-source',
        'poll-target', 'AWAITING_REVIEW'
      );
    `);
    const service = localOperator(database.sync);

    await expect(service.execute({
      kind: 'APPROVE_ALL',
      processName: 'stale-approve-all',
      input: {
        expectedSourcePollingRunId: 'stale-source',
        expectedTargetPollingRunId: 'poll-target',
        reviewer: 'operator@example.test',
        reason: 'accept current baseline',
      },
    })).resolves.toMatchObject({
      ok: false,
      kind: 'STALE_EVIDENCE',
      command: 'APPROVE_ALL',
    });
    database.close();
  });

  it.each(allAppDatabaseCases())(
    'rejects individual review when a current case disagrees with its outcome in $driver',
    async (testCase) => {
      const suffix = crypto.randomUUID();
      const processName = `individual-stale-${suffix}`;
      const bootstrapRunId = `run-individual-stale-${suffix}`;
      const persistence = await openTestAppPersistence(testCase);
      try {
        await persistence.execute(`
          INSERT INTO sync_bootstrap_runs (
            id, process_name, source_system_id, target_system_id, entity_id,
            sync_run_id, source_polling_run_id, target_polling_run_id,
            status
          ) VALUES (
            ?, ?, 'orders', 'fulfillment', 'order', ?,
            'poll-source', 'poll-target', 'AWAITING_REVIEW'
          )
        `, [bootstrapRunId, processName, `sync-individual-stale-${suffix}`]);
        await persistence.execute(`
          INSERT INTO sync_bootstrap_outcomes (
            bootstrap_run_id, system_id, external_id, outcome, reason,
            candidate_ids, evidence, proposal
          ) VALUES
            (?, 'orders', 'source-1', 'PENDING_MANUAL_REVIEW',
             'PARTIAL_MATCH', '["target-1"]', '{"version":2}',
             '{"kind":"REVIEW_MAPPING","candidateSystemRecordIds":["target-1"]}'),
            (?, 'fulfillment', 'target-1', 'PENDING_MANUAL_REVIEW',
             'PARTIAL_MATCH', '["source-1"]', '{"version":2}',
             '{"kind":"REVIEW_MAPPING","candidateSystemRecordIds":["source-1"]}')
        `, [bootstrapRunId, bootstrapRunId]);
        await persistence.execute(`
          INSERT INTO sync_bootstrap_review_cases (
            id, bootstrap_run_id, system_id, external_id, reason,
            candidate_ids, evidence, proposal, outcome, state,
            required_for_activation, snapshot_status
          ) VALUES
            (?, ?, 'orders', 'source-1', 'PARTIAL_MATCH',
             '["target-1"]', '{"version":1}',
             '{"kind":"REVIEW_MAPPING","candidateSystemRecordIds":["target-1"]}',
             'PENDING_MANUAL_REVIEW', 'OPEN', 1, 'CURRENT'),
            (?, ?, 'fulfillment', 'target-1', 'PARTIAL_MATCH',
             '["source-1"]', '{"version":2}',
             '{"kind":"REVIEW_MAPPING","candidateSystemRecordIds":["source-1"]}',
             'PENDING_MANUAL_REVIEW', 'OPEN', 1, 'CURRENT')
        `, [
          `case-individual-source-${suffix}`,
          bootstrapRunId,
          `case-individual-target-${suffix}`,
          bootstrapRunId,
        ]);
        const before = await persistence.sync.inspectBootstrap({
          processName,
        });

        await expect(persistence.sync.executeBootstrapOperatorCommand({
          kind: 'REVIEW',
          processName,
          bootstrapRunId,
          expectedRevision: before.revision,
          expectedSourcePollingRunId: 'poll-source',
          expectedTargetPollingRunId: 'poll-target',
          decision: 'APPROVE',
          sourceSystemRecordId: 'source-1',
          targetSystemRecordId: 'target-1',
          reviewer: 'operator@example.test',
          reason: 'approve exact pairing',
        })).rejects.toMatchObject({
          code: 'CORRUPT_STATE',
        });

        expect(await persistence.sync.inspectBootstrap({
          processName,
        })).toMatchObject({
          revision: before.revision,
          reviewCounts: { open: 2, resolved: 0 },
        });
      } finally {
        await persistence.close();
      }
    },
  );

  it.each(allAppDatabaseCases())(
    'rejects target-only classification when its current case is stale in $driver',
    async (testCase) => {
      const suffix = crypto.randomUUID();
      const processName = `classification-stale-${suffix}`;
      const bootstrapRunId = `run-classification-stale-${suffix}`;
      const persistence = await openTestAppPersistence(testCase);
      try {
        await persistence.execute(`
          INSERT INTO sync_bootstrap_runs (
            id, process_name, source_system_id, target_system_id, entity_id,
            sync_run_id, source_polling_run_id, target_polling_run_id,
            status
          ) VALUES (
            ?, ?, 'orders', 'fulfillment', 'order', ?,
            'poll-source', 'poll-target', 'AWAITING_REVIEW'
          )
        `, [bootstrapRunId, processName, `sync-classification-${suffix}`]);
        await persistence.execute(`
          INSERT INTO sync_bootstrap_outcomes (
            bootstrap_run_id, system_id, external_id, outcome, reason,
            candidate_ids, evidence, proposal
          ) VALUES (
            ?, 'fulfillment', 'target-only', 'UNMANAGED', 'TARGET_ONLY',
            '[]', '{"version":2}',
            '{"kind":"CLASSIFY_TARGET","classification":"UNMANAGED","systemRecordId":"target-only"}'
          )
        `, [bootstrapRunId]);
        await persistence.execute(`
          INSERT INTO sync_bootstrap_review_cases (
            id, bootstrap_run_id, system_id, external_id, reason,
            candidate_ids, evidence, proposal, outcome, state,
            required_for_activation, snapshot_status
          ) VALUES (
            ?, ?, 'fulfillment', 'target-only', 'TARGET_ONLY',
            '[]', '{"version":1}',
            '{"kind":"CLASSIFY_TARGET","classification":"UNMANAGED","systemRecordId":"target-only"}',
            'UNMANAGED', 'OPEN', 1, 'CURRENT'
          )
        `, [`case-classification-${suffix}`, bootstrapRunId]);
        const before = await persistence.sync.inspectBootstrap({
          processName,
        });

        await expect(persistence.sync.executeBootstrapOperatorCommand({
          kind: 'REVIEW',
          processName,
          bootstrapRunId,
          expectedRevision: before.revision,
          expectedSourcePollingRunId: 'poll-source',
          expectedTargetPollingRunId: 'poll-target',
          decision: 'CLASSIFY',
          targetSystemRecordId: 'target-only',
          classification: 'UNMANAGED',
          reviewer: 'operator@example.test',
          reason: 'classify the target-only record',
        })).rejects.toMatchObject({
          code: 'CORRUPT_STATE',
        });

        expect(await persistence.sync.inspectBootstrap({
          processName,
        })).toMatchObject({
          revision: before.revision,
          reviewCounts: { open: 1, resolved: 0 },
        });
      } finally {
        await persistence.close();
      }
    },
  );

  it.each(allAppDatabaseCases())(
    'preserves target-only classification provenance on repeat in $driver',
    async (testCase) => {
      const suffix = crypto.randomUUID();
      const processName = `classification-repeat-${suffix}`;
      const bootstrapRunId = `run-classification-repeat-${suffix}`;
      const persistence = await openTestAppPersistence(testCase);
      try {
        await persistence.execute(`
          INSERT INTO sync_bootstrap_runs (
            id, process_name, source_system_id, target_system_id, entity_id,
            sync_run_id, source_polling_run_id, target_polling_run_id,
            status
          ) VALUES (
            ?, ?, 'orders', 'fulfillment', 'order', ?,
            'poll-source', 'poll-target', 'AWAITING_REVIEW'
          )
        `, [bootstrapRunId, processName, `sync-classification-repeat-${suffix}`]);
        const proposal =
          '{"kind":"CLASSIFY_TARGET","classification":"UNMANAGED",' +
          '"systemRecordId":"target-only"}';
        await persistence.execute(`
          INSERT INTO sync_bootstrap_outcomes (
            bootstrap_run_id, system_id, external_id, outcome, reason,
            candidate_ids, evidence, proposal
          ) VALUES (
            ?, 'fulfillment', 'target-only', 'UNMANAGED', 'TARGET_ONLY',
            '[]', '{"record":"target-only"}', ?
          )
        `, [bootstrapRunId, proposal]);
        await persistence.execute(`
          INSERT INTO sync_bootstrap_review_cases (
            id, bootstrap_run_id, system_id, external_id, reason,
            candidate_ids, evidence, proposal, outcome, state,
            required_for_activation, snapshot_status
          ) VALUES (
            ?, ?, 'fulfillment', 'target-only', 'TARGET_ONLY',
            '[]', '{"record":"target-only"}', ?,
            'UNMANAGED', 'OPEN', 1, 'CURRENT'
          )
        `, [`case-classification-repeat-${suffix}`, bootstrapRunId, proposal]);
        const before = await persistence.sync.inspectBootstrap({ processName });
        const first = await persistence.sync.executeBootstrapOperatorCommand({
          kind: 'REVIEW',
          processName,
          bootstrapRunId,
          expectedRevision: before.revision,
          expectedSourcePollingRunId: 'poll-source',
          expectedTargetPollingRunId: 'poll-target',
          decision: 'CLASSIFY',
          targetSystemRecordId: 'target-only',
          classification: 'UNMANAGED',
          reviewer: 'original@example.test',
          reason: 'retain original classification',
        });
        await persistence.sync.executeBootstrapOperatorCommand({
          kind: 'REVIEW',
          processName,
          bootstrapRunId,
          expectedRevision: first.inspection.revision,
          expectedSourcePollingRunId: 'poll-source',
          expectedTargetPollingRunId: 'poll-target',
          decision: 'CLASSIFY',
          targetSystemRecordId: 'target-only',
          classification: 'UNMANAGED',
          reviewer: 'replacement@example.test',
          reason: 'do not replace attribution',
        });
        const retained = await persistence.execute<{
          reviewer: string;
          decision_reason: string;
        }>(`
          SELECT reviewer, decision_reason
          FROM sync_bootstrap_review_cases
          WHERE bootstrap_run_id = ?
        `, [bootstrapRunId]);
        expect(retained.rows).toEqual([{
          reviewer: 'original@example.test',
          decision_reason: 'retain original classification',
        }]);
      } finally {
        await persistence.close();
      }
    },
  );

  it('tags a missing run for Bootstrap proposal acceptance', async () => {
    const database = initializeDatabase(':memory:');
    const service = localOperator(database.sync);

    await expect(service.execute({
      kind: 'APPROVE_ALL',
      processName: 'missing-approve-all',
      input: {
        expectedSourcePollingRunId: 'poll-source',
        expectedTargetPollingRunId: 'poll-target',
        reviewer: 'operator@example.test',
        reason: 'accept current baseline',
      },
    })).resolves.toMatchObject({
      ok: false,
      kind: 'MISSING_RUN',
      command: 'APPROVE_ALL',
    });
    database.close();
  });

  it.each([
    ['STALE_REVISION', 'stale revision', 'STALE_REVISION'],
    ['INVALID_PHASE', 'invalid phase', 'INVALID_PHASE'],
  ] as const)(
    'tags %s persistence failures for bulk acceptance',
    async (code, message, expectedKind) => {
      const database = initializeDatabase(':memory:');
      database.exec(`
        INSERT INTO sync_bootstrap_runs (
          id, process_name, source_system_id, target_system_id, entity_id,
          sync_run_id, status
        ) VALUES (
          'run-failed-approve-all', 'failed-approve-all', 'orders',
          'fulfillment', 'order', 'sync-failed-approve-all',
          'AWAITING_REVIEW'
        );
      `);
      const service = commandFailureAdapter(
        database.sync,
        new SyncPersistenceCommandError(code, message),
      );

      await expect(service.execute({
        kind: 'APPROVE_ALL',
        processName: 'failed-approve-all',
        input: {
          expectedSourcePollingRunId: 'poll-source',
          expectedTargetPollingRunId: 'poll-target',
          reviewer: 'operator@example.test',
          reason: 'accept current baseline',
        },
      })).resolves.toMatchObject({
        ok: false,
        kind: expectedKind,
        command: 'APPROVE_ALL',
      });
      database.close();
    },
  );

  it('keeps unknown bulk acceptance failures visible', async () => {
    const database = initializeDatabase(':memory:');
    database.exec(`
      INSERT INTO sync_bootstrap_runs (
        id, process_name, source_system_id, target_system_id, entity_id,
        sync_run_id, status
      ) VALUES (
        'run-unknown-approve-all', 'unknown-approve-all', 'orders',
        'fulfillment', 'order', 'sync-unknown-approve-all',
        'AWAITING_REVIEW'
      );
    `);
    const failure = new Error('unexpected bulk acceptance failure');
    const service = commandFailureAdapter(database.sync, failure);

    await expect(service.execute({
      kind: 'APPROVE_ALL',
      processName: 'unknown-approve-all',
      input: {
        expectedSourcePollingRunId: 'poll-source',
        expectedTargetPollingRunId: 'poll-target',
        reviewer: 'operator@example.test',
        reason: 'accept current baseline',
      },
    })).resolves.toMatchObject({
      ok: false,
      kind: 'UNKNOWN_FAILURE',
      command: 'APPROVE_ALL',
      message: failure.message,
      error: failure,
    });
    database.close();
  });

  it('validates bulk acceptance attribution at the operator boundary',
    async () => {
    const database = initializeDatabase(':memory:');
    const service = localOperator(database.sync);

    await expect(service.execute({
      kind: 'APPROVE_ALL',
      processName: 'invalid-approve-all',
      input: {
        expectedSourcePollingRunId: 'poll-source',
        expectedTargetPollingRunId: 'poll-target',
        reviewer: 'operator@example.test',
        reason: '   ',
      },
    } as unknown as SyncBootstrapOperatorCommand)).resolves.toMatchObject({
      ok: false,
      kind: 'INVALID_COMMAND',
      command: 'APPROVE_ALL',
    });
    database.close();
  });

  it('supports bulk acceptance through asynchronous persistence', async () => {
    const database = initializeDatabase(':memory:');
    database.exec(`
      INSERT INTO sync_bootstrap_runs (
        id, process_name, source_system_id, target_system_id, entity_id,
        sync_run_id, source_polling_run_id, target_polling_run_id, status
      ) VALUES (
        'run-async-approve-all', 'async-approve-all', 'orders',
        'fulfillment', 'order', 'sync-async-approve-all', 'poll-source',
        'poll-target', 'AWAITING_REVIEW'
      );
    `);
    const persistence = database.sync;
    const service = localOperator({
      inspectBootstrap: async (input) => persistence.inspectBootstrap(input),
      executeBootstrapOperatorCommand: async (command) =>
        persistence.executeBootstrapOperatorCommand(command),
    });

    await expect(service.execute({
      kind: 'APPROVE_ALL',
      processName: 'async-approve-all',
      input: {
        expectedSourcePollingRunId: 'poll-source',
        expectedTargetPollingRunId: 'poll-target',
        reviewer: 'operator@example.test',
        reason: 'accept current baseline',
      },
    })).resolves.toMatchObject({
      ok: true,
      kind: 'APPROVE_ALL',
      result: {
        acceptedProposalGroupCount: 0,
        after: {
          status: {
            bootstrapRunId: 'run-async-approve-all',
          },
        },
      },
    });
    database.close();
  });

  it('starts the latest waiting Bootstrap run without polling', async () => {
    const database = initializeDatabase(':memory:');
    database.exec(`
      INSERT INTO sync_schedules (
        process_name, source_system, event_type, bootstrap_policy,
        recurrence, time_zone, enabled, next_due_at
      ) VALUES (
        'orders-to-fulfillment', 'orders', 'sync-schedule', 'required-once',
        '{"type":"hourly","minute":0}', 'UTC', 0,
        '2026-01-11T01:00:00.000Z'
      );
      INSERT INTO sync_bootstrap_runs (
        id, process_name, source_system_id, sync_run_id, status
      ) VALUES (
        'run-start', 'orders-to-fulfillment', 'orders', 'sync-start',
        'AWAITING_START'
      );
    `);
    const before = database.sync.inspectBootstrap({
      processName: 'orders-to-fulfillment',
    });
    const service = localOperator(database.sync);

    const outcome = await service.execute({
      kind: 'START',
      processName: 'orders-to-fulfillment',
      expectedRevision: before.revision,
    } as unknown as SyncBootstrapOperatorCommand);
    if (!outcome.ok) throw outcome.error;

    expect(outcome).toMatchObject({
      ok: true,
      kind: 'START',
      result: {
        after: {
          status: {
            bootstrapRunId: 'run-start',
            phase: 'BOOTSTRAPPING',
            revision: expect.not.stringMatching(before.revision),
          },
        },
      },
    });
    expect(database.prepare(`
      SELECT COUNT(*) AS count
      FROM polling_runs
      WHERE sync_run_id = 'sync-start'
    `).get()).toEqual({ count: 0 });
    database.close();
  });

  it('allows only one of two starts sharing a revision', async () => {
    const database = initializeDatabase(':memory:');
    database.exec(`
      INSERT INTO sync_bootstrap_runs (
        id, process_name, source_system_id, sync_run_id, status
      ) VALUES (
        'run-concurrent', 'concurrent-bootstrap', 'source', 'sync-concurrent',
        'AWAITING_START'
      );
    `);
    const service = localOperator(database.sync);
    const before = database.sync.inspectBootstrap({
      processName: 'concurrent-bootstrap',
    });
    const command = {
      kind: 'START' as const,
      processName: 'concurrent-bootstrap',
      expectedRevision: before.revision,
    };

    const outcomes = await Promise.all([
      service.execute(command),
      service.execute(command),
    ]);

    expect(outcomes.filter(({ ok }) => ok)).toHaveLength(1);
    expect(outcomes.filter(({ ok }) => !ok)).toMatchObject([
      {
        ok: false,
        kind: 'STALE_REVISION',
        command: 'START',
      },
    ]);
    expect(database.sync.inspectBootstrap({
      processName: 'concurrent-bootstrap',
    }).phase).toBe('BOOTSTRAPPING');
    database.close();
  });

  it('rejects starting a historical Bootstrap run', async () => {
    const database = initializeDatabase(':memory:');
    database.exec(`
      INSERT INTO sync_bootstrap_runs (
        id, process_name, source_system_id, sync_run_id, status, started_at
      ) VALUES
        (
          'run-historical', 'historical-bootstrap', 'source', 'sync-old',
          'FAILED', '2026-01-09 01:00:00'
        ),
        (
          'run-current', 'historical-bootstrap', 'source', 'sync-current',
          'AWAITING_START', '2026-01-10 01:00:00'
        );
    `);
    const service = localOperator(database.sync);
    const historical = database.sync.inspectBootstrap({
      processName: 'historical-bootstrap',
      bootstrapRunId: 'run-historical',
    });

    await expect(service.execute({
      kind: 'START',
      processName: 'historical-bootstrap',
      bootstrapRunId: historical.bootstrapRunId,
      expectedRevision: historical.revision,
    })).resolves.toMatchObject({
      ok: false,
      kind: 'STALE_EVIDENCE',
      command: 'START',
    });
    expect(database.sync.inspectBootstrap({
      processName: 'historical-bootstrap',
      bootstrapRunId: historical.bootstrapRunId,
    })).toEqual(historical);
    database.close();
  });

  it.each([
    'BOOTSTRAPPING',
    'AWAITING_REVIEW',
    'AWAITING_ACTIVATION',
    'SUCCESS',
    'FAILED',
  ] as const)('rejects START from the %s phase without mutation',
    async (status) => {
    const database = initializeDatabase(':memory:');
    database.exec(`
      INSERT INTO sync_bootstrap_runs (
        id, process_name, source_system_id, target_system_id, entity_id,
        sync_run_id, status
      ) VALUES (
        'run-phase', 'phase-bootstrap', 'source', 'target', 'entity',
        'sync-phase', '${status}'
      );
    `);
    const service = localOperator(database.sync);
    const before = database.sync.inspectBootstrap({
      processName: 'phase-bootstrap',
    });

    await expect(service.execute({
      kind: 'START',
      processName: 'phase-bootstrap',
      expectedRevision: before.revision,
    })).resolves.toMatchObject({
      ok: false,
      kind: 'INVALID_PHASE',
      command: 'START',
    });
    expect(database.sync.inspectBootstrap({
      processName: 'phase-bootstrap',
    })).toEqual(before);
    database.close();
  });

  it('tags missing and invalid START commands', async () => {
    const database = initializeDatabase(':memory:');
    const service = localOperator(database.sync);

    await expect(service.execute({
      kind: 'START',
      processName: 'missing-start',
    })).resolves.toMatchObject({
      ok: false,
      kind: 'MISSING_RUN',
      command: 'START',
    });
    await expect(service.execute({
      kind: 'START',
      processName: '   ',
    } as unknown as SyncBootstrapOperatorCommand)).resolves.toMatchObject({
      ok: false,
      kind: 'INVALID_COMMAND',
      command: 'START',
    });
    database.close();
  });

  it('distinguishes a missing Bootstrap run in command outcomes',
    async () => {
    const database = initializeDatabase(':memory:');
    const service = localOperator(database.sync);

    await expect(service.execute({
      kind: 'STATUS',
      processName: 'orders-to-fulfillment',
    })).resolves.toMatchObject({
      ok: false,
      kind: 'MISSING_RUN',
      command: 'STATUS',
      message: expect.stringContaining('start the engine'),
    });
    database.close();
  });

  it('validates command payloads at the operator boundary', async () => {
    const database = initializeDatabase(':memory:');
    const service = localOperator(database.sync);
    const invalidCommand = {
      kind: 'STATUS',
      processName: '   ',
    } as unknown as SyncBootstrapOperatorCommand;

    await expect(service.execute(invalidCommand)).resolves.toMatchObject({
      ok: false,
      kind: 'INVALID_COMMAND',
      command: 'STATUS',
    });
    database.close();
  });

  it('returns current cases through the command interface', async () => {
    const database = initializeDatabase(':memory:');
    database.exec(`
      INSERT INTO sync_bootstrap_runs (
        id, process_name, source_system_id, target_system_id, entity_id,
        sync_run_id, status
      ) VALUES (
        'run-cases', 'orders-to-fulfillment', 'orders', 'fulfillment',
        'order', 'sync-cases', 'AWAITING_REVIEW'
      );
      INSERT INTO sync_bootstrap_review_cases (
        id, bootstrap_run_id, system_id, external_id, reason,
        candidate_ids, state, required_for_activation, snapshot_status,
        proposal
      ) VALUES (
        'case-command', 'run-cases', 'orders', 'order-1', 'AMBIGUOUS',
        '["candidate-1"]', 'OPEN', 1, 'CURRENT',
        '{"kind":"REVIEW_MAPPING"}'
      );
    `);
    const service = localOperator(database.sync);

    await expect(service.execute({
      kind: 'CASES',
      processName: 'orders-to-fulfillment',
    })).resolves.toMatchObject({
      ok: true,
      kind: 'CASES',
      result: {
        bootstrapRunId: 'run-cases',
        cases: [{
          caseId: 'case-command',
          pairings: [{
            sourceSystemRecordId: 'order-1',
            targetSystemRecordId: 'candidate-1',
          }],
        }],
      },
    });
    database.close();
  });

  it('returns consistent post-command evidence for canonical REVIEW',
    async () => {
      const database = initializeDatabase(':memory:');
      database.exec(`
        INSERT INTO sync_bootstrap_runs (
          id, process_name, source_system_id, target_system_id, entity_id,
          sync_run_id, source_polling_run_id, target_polling_run_id, status
        ) VALUES (
          'run-review', 'review-bootstrap', 'orders', 'fulfillment', 'order',
          'sync-review', 'poll-source', 'poll-target', 'AWAITING_REVIEW'
        );
        INSERT INTO sync_bootstrap_review_cases (
          id, bootstrap_run_id, system_id, external_id, reason,
          candidate_ids, evidence, proposal, outcome, state,
          required_for_activation, snapshot_status
        ) VALUES
          (
            'case-source-review', 'run-review', 'orders', 'source-1',
            'PARTIAL_MATCH', '["target-1"]', '{}',
            '{"kind":"REVIEW_MAPPING"}', 'PENDING_MANUAL_REVIEW', 'OPEN',
            1, 'CURRENT'
          ),
          (
            'case-target-review', 'run-review', 'fulfillment', 'target-1',
            'PARTIAL_MATCH', '["source-1"]', '{}',
            '{"kind":"REVIEW_MAPPING"}', 'PENDING_MANUAL_REVIEW', 'OPEN',
            1, 'CURRENT'
          );
        INSERT INTO sync_bootstrap_outcomes (
          bootstrap_run_id, system_id, external_id, outcome, reason,
          candidate_ids, evidence, proposal
        ) VALUES
          (
            'run-review', 'orders', 'source-1', 'PENDING_MANUAL_REVIEW',
            'PARTIAL_MATCH', '["target-1"]', '{}',
            '{"kind":"REVIEW_MAPPING"}'
          ),
          (
            'run-review', 'fulfillment', 'target-1',
            'PENDING_MANUAL_REVIEW', 'PARTIAL_MATCH', '["source-1"]', '{}',
            '{"kind":"REVIEW_MAPPING"}'
          );
      `);
      const service = localOperator(database.sync);

      const outcome = await service.execute({
        kind: 'REVIEW',
        processName: 'review-bootstrap',
        input: {
          decision: 'APPROVE',
          expectedSourcePollingRunId: 'poll-source',
          expectedTargetPollingRunId: 'poll-target',
          sourceSystemRecordId: 'source-1',
          targetSystemRecordId: 'target-1',
          reviewer: 'operator@example.test',
          reason: 'approve the exact pairing',
        },
      });

      expect(outcome).toMatchObject({
        ok: true,
        kind: 'REVIEW',
        result: {
          decision: 'APPROVE',
          review: {
            sourceSystemRecordId: 'source-1',
            targetSystemRecordId: 'target-1',
            resolvedCaseCount: 2,
          },
          after: {
            status: {
              bootstrapRunId: 'run-review',
              reviewCounts: { open: 0, resolved: 2 },
            },
            cases: {
              bootstrapRunId: 'run-review',
            },
          },
        },
      });
      if (!outcome.ok || outcome.kind !== 'REVIEW') {
        throw new Error('Expected canonical REVIEW success');
      }
      const legacy = await service.execute({
        kind: 'APPROVE_PAIRING',
        processName: 'review-bootstrap',
        expectedRevision: outcome.result.after.status.revision,
        input: {
          expectedSourcePollingRunId: 'poll-source',
          expectedTargetPollingRunId: 'poll-target',
          sourceSystemRecordId: 'source-1',
          targetSystemRecordId: 'target-1',
          reviewer: 'legacy-operator@example.test',
          reason: 'preserve the legacy pairing command',
        },
      });
      expect(legacy).toMatchObject({
        ok: true,
        kind: 'APPROVE_PAIRING',
        result: {
          status: {
            bootstrapRunId: 'run-review',
          },
          cases: {
            bootstrapRunId: 'run-review',
          },
        },
      });
      const retained = database.prepare(`
        SELECT reviewer, decision_reason
        FROM sync_bootstrap_review_cases
        WHERE bootstrap_run_id = 'run-review'
          AND system_id = 'orders'
      `).get();
      expect(retained).toEqual({
        reviewer: 'operator@example.test',
        decision_reason: 'approve the exact pairing',
      });
      database.close();
    },
  );

  it('groups mirrored cases by the stable logical pairing they represent',
    async () => {
      const database = initializeDatabase(':memory:');
      database.exec(`
        INSERT INTO sync_bootstrap_runs (
          id, process_name, source_system_id, target_system_id, entity_id,
          sync_run_id, status
        ) VALUES (
          'run-linked-cases', 'orders-to-fulfillment', 'orders',
          'fulfillment', 'order', 'sync-linked-cases', 'AWAITING_REVIEW'
        );
        INSERT INTO sync_bootstrap_review_cases (
          id, bootstrap_run_id, system_id, external_id, reason,
          candidate_ids, state, required_for_activation, snapshot_status,
          proposal
        ) VALUES
          (
            'case-source', 'run-linked-cases', 'orders', 'order-1',
            'AMBIGUOUS', '["fulfillment-1"]', 'OPEN', 1, 'CURRENT',
            '{"kind":"REVIEW_MAPPING"}'
          ),
          (
            'case-target', 'run-linked-cases', 'fulfillment',
            'fulfillment-1', 'AMBIGUOUS', '["order-1"]', 'OPEN', 1, 'CURRENT',
            '{"kind":"REVIEW_MAPPING"}'
          );
      `);
      const service = localOperator(database.sync);

      const first = await service.execute({
        kind: 'CASES',
        processName: 'orders-to-fulfillment',
      });
      const second = await service.execute({
        kind: 'CASES',
        processName: 'orders-to-fulfillment',
      });
      if (!first.ok || !second.ok) throw new Error('Expected CASES success');

      expect(first.result.cases).toHaveLength(2);
      expect(first.result.cases.map(({ caseId }) => caseId)).toEqual([
        'case-source',
        'case-target',
      ]);
      expect(first.result.cases[0]?.caseGroupId).toEqual(
        expect.any(String),
      );
      expect(first.result.cases[0]?.caseGroupId).toBe(
        first.result.cases[1]?.caseGroupId,
      );
      expect(first.result.cases).toEqual(second.result.cases);
      database.close();
    });

  it('exposes role-aware pairings for every review case orientation',
    async () => {
    const database = initializeDatabase(':memory:');
    database.exec(`
      INSERT INTO sync_bootstrap_runs (
        id, process_name, source_system_id, target_system_id, entity_id,
        sync_run_id, status
      ) VALUES (
        'run-pairings', 'orders-to-fulfillment', 'orders', 'fulfillment',
        'order', 'sync-pairings', 'AWAITING_REVIEW'
      );
      INSERT INTO sync_bootstrap_review_cases (
        id, bootstrap_run_id, system_id, external_id, reason,
        candidate_ids, state, required_for_activation, snapshot_status,
        proposal
      ) VALUES
        (
          'case-source-many', 'run-pairings', 'orders', 'order-1',
          'AMBIGUOUS', '["fulfillment-1","fulfillment-2"]', 'OPEN', 1,
          'CURRENT', '{"kind":"REVIEW_MAPPING"}'
        ),
        (
          'case-target-many', 'run-pairings', 'fulfillment',
          'fulfillment-3', 'AMBIGUOUS', '["order-2","order-3"]', 'OPEN', 1,
          'CURRENT', '{"kind":"REVIEW_MAPPING"}'
        ),
        (
          'case-target-only', 'run-pairings', 'fulfillment',
          'fulfillment-only', 'TARGET_ONLY', '[]', 'OPEN', 1,
          'CURRENT', '{"kind":"CLASSIFY_TARGET"}'
        );
    `);
    const service = localOperator(database.sync);

    const outcome = await service.execute({
      kind: 'CASES',
      processName: 'orders-to-fulfillment',
    });
    if (!outcome.ok) throw new Error(outcome.message);

    expect(outcome.result.cases.map(({ caseId, pairings }) => ({
      caseId,
      pairings,
    }))).toEqual([
      {
        caseId: 'case-source-many',
        pairings: [
          {
            sourceSystemRecordId: 'order-1',
            targetSystemRecordId: 'fulfillment-1',
          },
          {
            sourceSystemRecordId: 'order-1',
            targetSystemRecordId: 'fulfillment-2',
          },
        ],
      },
      {
        caseId: 'case-target-many',
        pairings: [
          {
            sourceSystemRecordId: 'order-2',
            targetSystemRecordId: 'fulfillment-3',
          },
          {
            sourceSystemRecordId: 'order-3',
            targetSystemRecordId: 'fulfillment-3',
          },
        ],
      },
      {
        caseId: 'case-target-only',
        pairings: [],
      },
    ]);
    database.close();
  });

  it.each([
    ['STALE_REVISION', 'stale revision', 'STALE_REVISION'],
    ['INVALID_PHASE', 'invalid phase', 'INVALID_PHASE'],
    ['UNRESOLVED_REVIEW', 'unresolved review', 'UNRESOLVED_REVIEW'],
    [
      'STALE_EVIDENCE',
      'snapshot evidence changed',
      'STALE_EVIDENCE',
    ],
    [
      'OVER_AGE_EVIDENCE',
      'snapshot maximum age exceeded',
      'OVER_AGE_EVIDENCE',
    ],
    ['MISSING_CONTRIBUTION', 'missing contribution', 'MISSING_CONTRIBUTION'],
    ['CONTRIBUTION_FAILED', 'contribution failed', 'CONTRIBUTION_FAILED'],
    ['CORRUPT_STATE', 'corrupt state', 'CORRUPT_STATE'],
  ] as const)(
    'tags %s persistence failures (%s) as %s outcomes',
    async (code, message, expectedKind) => {
      const database = initializeDatabase(':memory:');
      database.exec(`
        INSERT INTO sync_bootstrap_runs (
          id, process_name, source_system_id, target_system_id, entity_id,
          sync_run_id, status
        ) VALUES (
          'run-failure', 'orders-to-fulfillment', 'orders', 'fulfillment',
          'order', 'sync-failure', 'AWAITING_REVIEW'
        );
      `);
      const service = commandFailureAdapter(
        database.sync,
        new SyncPersistenceCommandError(code, message),
      );

      await expect(service.execute({
        kind: 'APPROVE_PAIRING',
        processName: 'orders-to-fulfillment',
        input: {
          expectedSourcePollingRunId: 'source-1',
          expectedTargetPollingRunId: 'target-1',
          sourceSystemRecordId: 'source-record-1',
          targetSystemRecordId: 'target-record-1',
          reviewer: 'operator',
          reason: 'Verified pairing.',
        },
      })).resolves.toMatchObject({
        ok: false,
        kind: expectedKind,
        command: 'APPROVE_PAIRING',
        message: expect.any(String),
      });
      database.close();
    },
  );

  it('keeps unknown command failures visible', async () => {
    const database = initializeDatabase(':memory:');
    database.exec(`
      INSERT INTO sync_bootstrap_runs (
        id, process_name, source_system_id, target_system_id, entity_id,
        sync_run_id, status
      ) VALUES (
        'run-unknown', 'orders-to-fulfillment', 'orders', 'fulfillment',
        'order', 'sync-unknown', 'AWAITING_REVIEW'
      );
    `);
    const failure = new Error('unexpected contribution failure');
    const service = commandFailureAdapter(database.sync, failure);

    await expect(service.execute({
      kind: 'REJECT_PAIRING',
      processName: 'orders-to-fulfillment',
      input: {
        expectedSourcePollingRunId: 'source-1',
        expectedTargetPollingRunId: 'target-1',
        sourceSystemRecordId: 'source-record-1',
        targetSystemRecordId: 'target-record-1',
        reviewer: 'operator',
        reason: 'Rejected pairing.',
      },
    })).resolves.toMatchObject({
      ok: false,
      kind: 'UNKNOWN_FAILURE',
      command: 'REJECT_PAIRING',
      message: 'unexpected contribution failure',
      error: failure,
    });
    database.close();
  });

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

    const transaction = await database.sync.executeBootstrapOperatorCommand({
      kind: 'REFRESH',
      processName: 'orders-to-fulfillment',
      bootstrapRunId: 'run-refresh-command',
      expectedRevision: before.revision,
      snapshot: 'source',
    });
    const after = transaction.inspection;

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

    await expect(database.sync.executeBootstrapOperatorCommand({
      kind: 'REFRESH',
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

    await expect(database.sync.executeBootstrapOperatorCommand({
      kind: 'REFRESH',
      processName: 'orders-to-fulfillment',
      bootstrapRunId: 'run-identity-command',
      expectedRevision: before.revision,
      snapshot: 'source',
    })).rejects.toMatchObject({ code: 'CONTRIBUTION_FAILED' });
    database.close();
  });

  it('composes status for an explicitly selected Bootstrap run',
    async () => {
    const database = initializeDatabase(':memory:');
    database.exec(`
      INSERT INTO sync_bootstrap_runs (
        id, process_name, source_system_id, target_system_id, entity_id,
        sync_run_id, status, started_at, source_polling_run_id,
        target_polling_run_id, schedule_was_enabled
      ) VALUES (
        'run-old', 'orders-to-fulfillment', 'orders', 'fulfillment', 'order',
        'sync-run-old', 'AWAITING_REVIEW', '2026-01-09 01:00:00',
        'source-1', 'target-1', 1
      );
      INSERT INTO sync_schedules (
        process_name, source_system, event_type, recurrence, time_zone,
        enabled, next_due_at
      ) VALUES (
        'orders-to-fulfillment', 'orders', 'orders-sync',
        '{"type":"daily","localTime":"01:00"}', 'UTC', 0,
        '2026-01-10 01:00:00'
      );
    `);
    const service = localOperator(database.sync);
    const outcome = await service.execute({
      kind: 'STATUS',
      processName: 'orders-to-fulfillment',
      bootstrapRunId: 'run-old',
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) throw new Error(outcome.message);
    const status = outcome.result;

    expect(status).toMatchObject({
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
        current: 0,
        open: 0,
        resolved: 0,
      },
      schedule: {
        registered: true,
        enabled: false,
        nextDueAt: '2026-01-10 01:00:00',
        wasEnabledBeforeBootstrap: true,
      },
    });
    expect(status.revision).toEqual(expect.any(String));
    database.close();
  });

  it('rejects an explicit run owned by a different process', async () => {
    const database = initializeDatabase(':memory:');
    database.exec(`
      INSERT INTO sync_bootstrap_runs (
        id, process_name, source_system_id, target_system_id, entity_id,
        sync_run_id, status
      ) VALUES (
        'run-other', 'inventory-to-warehouse', 'inventory', 'warehouse',
        'item', 'sync-other', 'AWAITING_REVIEW'
      );
    `);
    const service = localOperator(database.sync);

    await expect(service.execute({
      kind: 'STATUS',
      processName: 'orders-to-fulfillment',
      bootstrapRunId: 'run-other',
    })).resolves.toMatchObject({
      ok: false,
      message:
        'Bootstrap run run-other belongs to inventory-to-warehouse, ' +
          'not orders-to-fulfillment',
    });
    database.close();
  });

  it.each(allAppDatabaseCases())(
    'rejects historical REVIEW commands in $driver',
    async (testCase) => {
      const suffix = crypto.randomUUID();
      const processName = `historical-review-${suffix}`;
      const oldRunId = `bootstrap-old-${suffix}`;
      const persistence = await openTestAppPersistence(testCase);
      try {
        await persistence.execute(`
          INSERT INTO sync_bootstrap_runs (
            id, process_name, source_system_id, target_system_id, entity_id,
            sync_run_id, source_polling_run_id, target_polling_run_id,
            status, started_at
          ) VALUES
            (?, ?, 'orders', 'fulfillment', 'order', ?,
             'poll-source-old', 'poll-target-old', 'AWAITING_REVIEW',
             '2026-01-01 00:00:00'),
            (?, ?, 'orders', 'fulfillment', 'order', ?,
             'poll-source-new', 'poll-target-new', 'AWAITING_REVIEW',
             '2026-01-02 00:00:00')
        `, [
          oldRunId,
          processName,
          `sync-old-${suffix}`,
          `bootstrap-new-${suffix}`,
          processName,
          `sync-new-${suffix}`,
        ]);
        await persistence.execute(`
          INSERT INTO sync_bootstrap_review_cases (
            id, bootstrap_run_id, system_id, external_id, reason,
            candidate_ids, evidence, proposal, outcome, state,
            required_for_activation, snapshot_status
          ) VALUES
            (?, ?, 'orders', 'source-old', 'PARTIAL_MATCH',
             '["target-old"]', '{}',
             '{"kind":"REVIEW_MAPPING"}',
             'PENDING_MANUAL_REVIEW', 'OPEN', 1, 'CURRENT'),
            (?, ?, 'fulfillment', 'target-old', 'PARTIAL_MATCH',
             '["source-old"]', '{}',
             '{"kind":"REVIEW_MAPPING"}',
             'PENDING_MANUAL_REVIEW', 'OPEN', 1, 'CURRENT')
        `, [
          `case-source-${suffix}`,
          oldRunId,
          `case-target-${suffix}`,
          oldRunId,
        ]);
        const service = localOperator(persistence.sync);
        const oldRun = await persistence.sync.inspectBootstrap({
          processName,
          bootstrapRunId: oldRunId,
        });

        const outcome = await service.execute({
          kind: 'REVIEW',
          processName,
          bootstrapRunId: oldRunId,
          expectedRevision: oldRun.revision,
          input: {
            decision: 'APPROVE',
            expectedSourcePollingRunId: 'poll-source-old',
            expectedTargetPollingRunId: 'poll-target-old',
            sourceSystemRecordId: 'source-old',
            targetSystemRecordId: 'target-old',
            reviewer: 'operator@example.test',
            reason: 'approve historical proposal',
          },
        });

        expect(outcome).toMatchObject({
          ok: false,
          kind: 'STALE_EVIDENCE',
          command: 'REVIEW',
        });
      } finally {
        await persistence.close();
      }
    },
  );

  it('refreshes the latest active Bootstrap through a process contribution', async () => {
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
            syncRunId: 'sync-current',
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
          }),
        },
      },
    );
    database.exec(`
      INSERT INTO sync_schedules (
        process_name, source_system, event_type, recurrence,
        time_zone, enabled, next_due_at
      ) VALUES (
        'orders-to-fulfillment', 'orders', 'sync-schedule',
        '{"type":"hourly","minute":0}', 'UTC', 1,
        '2026-01-11T01:00:00.000Z'
      );
      INSERT INTO sync_bootstrap_runs (
        id, process_name, source_system_id, target_system_id, entity_id,
        sync_run_id, source_polling_run_id, target_polling_run_id, status
      ) VALUES (
        'run-current', 'orders-to-fulfillment', 'orders', 'fulfillment',
        'order', 'sync-current', 'source-before', 'target-before',
        'AWAITING_REVIEW'
      );
    `);
    const service = localOperator(database.sync);

    const outcome = await service.execute({
      kind: 'REFRESH',
      processName: 'orders-to-fulfillment',
      snapshot: 'source',
    });

    expect(outcome).toMatchObject({
      ok: true,
      kind: 'REFRESH',
      result: {
        bootstrapRunId: 'run-current',
        snapshot: 'source',
        before: {
          sourceSnapshotId: 'source-before',
          targetSnapshotId: 'target-before',
        },
        after: {
          status: {
            phase: 'AWAITING_ACTIVATION',
            sourceSnapshotId: 'source-after',
            targetSnapshotId: 'target-before',
          },
          cases: {
            bootstrapRunId: 'run-current',
          },
        },
        outcomes: {
          total: 1,
          autoMatches: 1,
          pendingManualReview: 0,
        },
      },
    });
    database.close();
  });

  it('rejects refresh for historical and activated Bootstrap runs', async () => {
    const database = initializeDatabase(
      ':memory:',
      undefined,
      undefined,
      {
        bootstrapRefresh: {
          processName: 'orders-to-fulfillment',
          refresh: async () => {
            throw new Error('historical runs must not reach the process');
          },
        },
      },
    );
    database.exec(`
      INSERT INTO sync_schedules (
        process_name, source_system, event_type, recurrence,
        time_zone, enabled, next_due_at
      ) VALUES (
        'orders-to-fulfillment', 'orders', 'sync-schedule',
        '{"type":"hourly","minute":0}', 'UTC', 1,
        '2026-01-11T01:00:00.000Z'
      );
      INSERT INTO sync_bootstrap_runs (
        id, process_name, source_system_id, target_system_id, entity_id,
        sync_run_id, source_polling_run_id, target_polling_run_id,
        status, started_at
      ) VALUES
        ('run-old', 'orders-to-fulfillment', 'orders', 'fulfillment', 'order',
         'sync-old', 'source-old', 'target-old', 'AWAITING_REVIEW',
         '2026-01-09 01:00:00'),
        ('run-latest', 'orders-to-fulfillment', 'orders', 'fulfillment',
         'order', 'sync-latest', 'source-new', 'target-new',
         'AWAITING_REVIEW', '2026-01-10 01:00:00');
    `);
    const service = localOperator(database.sync);

    await expect(service.execute({
      kind: 'REFRESH',
      processName: 'orders-to-fulfillment',
      snapshot: 'source',
      bootstrapRunId: 'run-old',
    })).resolves.toMatchObject({
      ok: false,
      message: expect.stringMatching(/not the latest/),
    });

    database.prepare(`
      UPDATE sync_bootstrap_runs
      SET status = 'SUCCESS'
      WHERE id = 'run-latest'
    `).run();
    await expect(service.execute({
      kind: 'REFRESH',
      processName: 'orders-to-fulfillment',
      snapshot: 'target',
    })).resolves.toMatchObject({
      ok: false,
      kind: 'INVALID_PHASE',
      message: expect.stringMatching(/SUCCESS.*cannot be refreshed/),
    });
    database.close();
  });
});

describe('SQLite Sync Bootstrap inspection persistence', () => {
  it.each(allAppDatabaseCases())(
    'preserves operator-visible Bootstrap semantics in $driver',
    async (configuredCase) => {
      const directory = configuredCase.driver === 'sqlite'
        ? mkdtempSync(path.join(tmpdir(), 'bootstrap-parity-'))
        : undefined;
      if (directory !== undefined) directories.push(directory);
      const testCase = configuredCase.driver === 'sqlite' && directory
        ? {
            ...configuredCase,
            connection: path.join(directory, 'app.db'),
          }
        : configuredCase;
      const suffix = crypto.randomUUID();
      const processName = `orders-to-fulfillment-${suffix}`;
      const bootstrapRunId = `bootstrap-${suffix}`;
      const caseId = `case-${suffix}`;
      const writable = await openTestAppPersistence(testCase);
      try {
        await writable.execute(`
          INSERT INTO sync_bootstrap_runs (
            id, process_name, source_system_id, target_system_id, entity_id,
            sync_run_id, status, started_at
          ) VALUES (?, ?, 'orders', 'fulfillment', 'order', ?,
            'AWAITING_REVIEW', '2026-01-10 01:00:00')
        `, [bootstrapRunId, processName, `sync-${suffix}`]);
        await writable.execute(`
          INSERT INTO sync_bootstrap_review_cases (
            id, bootstrap_run_id, system_id, external_id, reason,
            candidate_ids, state, required_for_activation, snapshot_status,
            proposal
          ) VALUES (?, ?, 'orders', 'order-1', 'AMBIGUOUS',
            '["candidate-1"]', 'OPEN', 1, 'CURRENT',
            '{"kind":"REVIEW_MAPPING","payload":{"secret":"redact-me"}}')
        `, [caseId, bootstrapRunId]);
        await writable.execute(`
          INSERT INTO sync_schedules (
            process_name, source_system, event_type, recurrence,
            time_zone, enabled, next_due_at
          ) VALUES (?, 'orders', 'sync-schedule',
            '{"type":"daily","localTime":"01:00"}', 'UTC', 1,
            '2026-01-11 01:00:00')
        `, [processName]);
      } finally {
        await writable.close();
      }

      const inspection =
        await openTestReadOnlySyncPersistence(testCase);
      try {
        const service = localOperator(inspection);
        const status = await service.execute({
          kind: 'STATUS',
          processName,
        });
        const cases = await service.execute({
          kind: 'CASES',
          processName,
        });

        expect(status).toMatchObject({
          ok: true,
          result: {
            bootstrapRunId,
            phase: 'AWAITING_REVIEW',
            reviewCounts: {
              current: 1,
              open: 1,
              resolved: 0,
            },
          },
        });
        expect(cases).toMatchObject({
          ok: true,
          result: {
            bootstrapRunId,
            cases: [{
              caseId,
              bootstrapRunId,
              systemId: 'orders',
              externalId: 'order-1',
              proposalKind: 'REVIEW_MAPPING',
            }],
          },
        });
        if (!cases.ok) throw new Error(cases.message);
        expect(JSON.stringify(cases.result)).not.toContain('redact-me');
        await expect(Promise.resolve().then(() =>
          inspection.enableSyncSchedule({
            processName,
            expectedRevision: 'fixture',
          }),
        )).rejects.toThrow(/readonly database|Read-only APP Database/u);
      } finally {
        await inspection.close();
      }
    },
  );

  it('opens an existing APP Database read-only and serves operator-safe data', async () => {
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

    const persistence = await openReadOnlySyncBootstrapInspection({
      driver: 'sqlite',
      connection: databasePath,
    });
    const service = localOperator(persistence);

    const statusOutcome = await service.execute({
      kind: 'STATUS',
      processName: 'orders-to-fulfillment',
    });
    const casesOutcome = await service.execute({
      kind: 'CASES',
      processName: 'orders-to-fulfillment',
    });
    await persistence.close();
    await persistence.close();

    expect(statusOutcome.ok).toBe(true);
    expect(casesOutcome.ok).toBe(true);
    if (!statusOutcome.ok) throw new Error(statusOutcome.message);
    if (!casesOutcome.ok) throw new Error(casesOutcome.message);
    const status = statusOutcome.result;
    const cases = casesOutcome.result;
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
    expect(cases).toMatchObject({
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
    expect(() => persistence.inspectBootstrap({
      processName: 'orders-to-fulfillment',
    }))
      .toThrow(/not open/);
  });

  it('fails actionably when the APP Database file does not exist', async () => {
    const directory = mkdtempSync(path.join(
      tmpdir(),
      'bootstrap-inspection-',
    ));
    directories.push(directory);
    const databasePath = path.join(directory, 'missing.db');

    await expect(openReadOnlySyncBootstrapInspection({
      driver: 'sqlite',
      connection: databasePath,
    })).rejects.toThrow(/Unable to open the APP Database.*missing\.db/);
  });

  it('fails actionably on malformed persisted review data', async () => {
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
    const persistence = await openReadOnlySyncBootstrapInspection({
      driver: 'sqlite',
      connection: databasePath,
    });
    const service = localOperator(persistence);

    await expect(service.execute({
      kind: 'CASES',
      processName: 'orders-to-fulfillment',
    })).resolves.toMatchObject({
      ok: false,
      message: expect.stringMatching(/Review case case-bad.*malformed/),
    });
    await persistence.close();
  });

  it('does not migrate or mutate an existing database when opened', async () => {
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

    const persistence = await openReadOnlySyncBootstrapInspection({
      driver: 'sqlite',
      connection: databasePath,
    });
    await persistence.close();

    expect(readFileSync(databasePath)).toEqual(originalContents);
    const reopened = new Database(databasePath);
    const tables = reopened.prepare(`
      SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name
    `).all() as Array<{ name: string }>;
    reopened.close();
    expect(tables).toEqual([{ name: 'marker' }]);
  });
});
