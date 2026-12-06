// SPDX-License-Identifier: Apache-2.0
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  SyncClaimProcessResult,
  SyncRunClaim,
} from '../../src/contracts/sync-schedule.js';
import { initializeDatabase } from '../../src/persistence/database.js';
import type { DatabaseConnection } from '../../src/persistence/database.js';
import { SyncScheduleService } from '../../src/sync/schedule.js';
import { SyncScheduleWorker } from '../../src/workers/sync-schedule-worker.js';

const databases: DatabaseConnection[] = [];

afterEach(() => {
  for (const database of databases.splice(0)) {
    if (database.open) {
      database.close();
    }
  }
});

function createContext(): {
  database: DatabaseConnection;
  service: SyncScheduleService;
} {
  const database = initializeDatabase(':memory:');
  databases.push(database);
  return {
    database,
    service: new SyncScheduleService(database),
  };
}

async function completeClaimLifecycle(
  database: DatabaseConnection,
  claim: SyncRunClaim,
  suffix: string,
): Promise<SyncClaimProcessResult> {
  database.exec(`
    INSERT INTO systems (id, name, type)
    VALUES
      ('worker-source', 'Worker Source', 'api'),
      ('worker-target', 'Worker Target', 'api')
    ON CONFLICT(id) DO NOTHING;
    INSERT INTO entities (id, name, zod_schema)
    VALUES ('worker-entity', 'Worker Entity', '{}')
    ON CONFLICT(id) DO NOTHING;
  `);
  const pollingRunId = `worker-poll-${suffix}`;
  await database.sync.acquirePolling({
    pollingRunId,
    system: {
      id: 'worker-source',
      name: 'Worker Source',
      connectionType: 'api',
    },
    entity: { id: 'worker-entity', name: 'Worker Entity', schema: {} },
    syncRunId: claim.id,
    failureName: 'Polling failed',
    emptySnapshotMessage: 'Polling was empty',
    allowEmptySnapshot: true,
    loadRecords: async () => [],
  });
  return {
    pollingRunId,
    reconciliation: {
      sourceSystemId: 'worker-source',
      targetSystemId: 'worker-target',
      entityId: 'worker-entity',
      matchedCount: 0,
      unmappedCount: 0,
      pendingManualReviewCount: 0,
      status: 'SUCCESS',
      policySatisfied: true,
    },
  };
}

const definition = {
  processName: 'worker-schedule',
  sourceSystem: 'source',
  recurrence: {
    type: 'hourly' as const,
    minute: 0,
  },
  timeZone: 'UTC',
};

describe('SyncScheduleWorker', () => {
  it('advances every definition once and counts only actions-ready work', async () => {
    const { service } = createContext();
    const definitions = [
      { ...definition, processName: 'retry-released' },
      { ...definition, processName: 'lease-lost' },
      { ...definition, processName: 'idle' },
      { ...definition, processName: 'bootstrap-gated' },
      { ...definition, processName: 'downstream-active' },
      { ...definition, processName: 'actions-ready' },
    ];
    const advance = vi.spyOn(service, 'advance')
      .mockResolvedValueOnce({
        status: 'RETRY_RELEASED',
        processName: 'retry-released',
        runId: 'retry-run',
        scheduledOccurrenceAt: '2026-01-10T11:00:00.000Z',
        triggerId: 'retry-trigger',
        attempts: 1,
        errorCategory: 'UNEXPECTED_ERROR',
      })
      .mockResolvedValueOnce({
        status: 'LEASE_LOST',
        processName: 'lease-lost',
        runId: 'lost-run',
      })
      .mockResolvedValueOnce({
        status: 'IDLE',
        processName: 'idle',
      })
      .mockResolvedValueOnce({
        status: 'BOOTSTRAP_GATED',
        processName: 'bootstrap-gated',
      })
      .mockResolvedValueOnce({
        status: 'DOWNSTREAM_ACTIVE',
        processName: 'downstream-active',
        runId: 'downstream-run',
        scheduledOccurrenceAt: '2026-01-10T11:00:00.000Z',
        triggerId: 'downstream-trigger',
      })
      .mockResolvedValueOnce({
        status: 'ACTIONS_READY',
        processName: 'actions-ready',
        runId: 'ready-run',
        scheduledOccurrenceAt: '2026-01-10T11:00:00.000Z',
        triggerId: 'ready-trigger',
        attempts: 1,
      });

    await expect(new SyncScheduleWorker(service, definitions, {
      owner: 'worker-a',
      now: new Date('2026-01-10T11:01:00.000Z'),
      processClaim: vi.fn(),
    }).run()).resolves.toBe(1);

    expect(advance).toHaveBeenCalledTimes(definitions.length);
    for (const [index, scheduledDefinition] of definitions.entries()) {
      expect(advance).toHaveBeenNthCalledWith(
        index + 1,
        scheduledDefinition,
        expect.objectContaining({
          owner: 'worker-a',
          clock: expect.any(Function),
          processClaim: expect.any(Function),
        }),
      );
    }
  });

  it('isolates Bootstrap failure from later schedule advancement', async () => {
    const { database, service } = createContext();
    const logger = {
      info: vi.fn(),
      error: vi.fn(),
    };
    service.register(definition, new Date('2026-01-10T10:30:00.000Z'));
    const processBootstrap = vi.fn(async () => {
      throw new Error('Bootstrap leaked jane.doe@example.test');
    });
    const processClaim = vi.fn(async (claim: SyncRunClaim) => {
      expect(processBootstrap).toHaveBeenCalledOnce();
      return await completeClaimLifecycle(
        database,
        claim,
        'bootstrap-isolation',
      );
    });

    await expect(new SyncScheduleWorker(service, [definition], {
      owner: 'worker-a',
      now: new Date('2026-01-10T11:01:00.000Z'),
      processBootstrap,
      processClaim,
      logger,
    }).run()).resolves.toBe(1);

    expect(processClaim).toHaveBeenCalledOnce();
    expect(database.prepare(`
      SELECT phase
      FROM sync_runs
    `).get()).toEqual({ phase: 'ACTIONS_READY' });
    const logText = logger.error.mock.calls.flat().map(String).join(' ');
    expect(logText).toContain('Bootstrap FAILED');
    expect(logText).toContain('UNEXPECTED_ERROR');
    expect(logText).not.toContain('jane.doe@example.test');
  });

  it('claims and processes a durably requested manual occurrence', async () => {
    const { database, service } = createContext();
    service.register(definition, new Date('2026-01-10T10:00:00.000Z'));
    const requested = database.sync.requestManualSyncRun({
      processName: definition.processName,
      requestedAt: new Date('2026-01-10T10:30:00.000Z'),
    });
    if (!requested.accepted) {
      throw new Error('Expected the manual request to be accepted');
    }
    const processClaim = vi.fn(async (claim: SyncRunClaim) => {
      return await completeClaimLifecycle(database, claim, 'manual-request');
    });
    const worker = new SyncScheduleWorker(service, [definition], {
      owner: 'worker-a',
      now: new Date('2026-01-10T10:31:00.000Z'),
      processClaim,
    });

    await expect(worker.run()).resolves.toBe(1);

    expect(processClaim).toHaveBeenCalledOnce();
    expect(processClaim.mock.calls[0]?.[0]).toMatchObject({
      id: requested.runId,
      triggerId: requested.triggerId,
      scheduledOccurrenceAt: requested.scheduledOccurrenceAt,
      attempts: 1,
      leaseOwner: 'worker-a',
    });
    expect(database.prepare(`
      SELECT phase, lease_owner, lease_expires_at
      FROM sync_runs
      WHERE id = ?
    `).get(requested.runId)).toEqual({
      phase: 'ACTIONS_READY',
      lease_owner: 'worker-a',
      lease_expires_at: '2026-01-10T10:36:00.000Z',
    });
  });

  it('advances a claimed run through durable Sync lifecycle commands', async () => {
    const { database, service } = createContext();
    database.exec(`
      INSERT INTO systems (id, name, type)
      VALUES
        ('worker-source', 'Worker Source', 'api'),
        ('worker-target', 'Worker Target', 'api');
      INSERT INTO entities (id, name, zod_schema)
      VALUES ('worker-entity', 'Worker Entity', '{}');
    `);
    service.register(definition, new Date('2026-01-10T10:30:00.000Z'));
    let claimedRunId: string | undefined;
    const worker = new SyncScheduleWorker(service, [definition], {
      owner: 'worker-a',
      now: new Date('2026-01-10T11:01:00.000Z'),
      processClaim: async (claim, signal) => {
        claimedRunId = claim.id;
        expect(claim.phase).toBe('POLLING');
        expect(signal).toBeInstanceOf(AbortSignal);
        expect(signal.aborted).toBe(false);
        expect(database.prepare(`
          SELECT phase
          FROM sync_runs
          WHERE id = ?
        `).get(claim.id)).toEqual({ phase: 'POLLING' });
        return await completeClaimLifecycle(database, claim, 'lifecycle');
      },
    });

    await expect(worker.run()).resolves.toBe(1);

    expect(database.prepare(`
      SELECT phase, completed_at
      FROM sync_runs
    `).get()).toEqual({
      phase: 'ACTIONS_READY',
      completed_at: null,
    });
    expect(database.prepare(`
      SELECT status, record_count, sync_run_id
      FROM polling_runs
      WHERE id = 'worker-poll-lifecycle'
    `).get()).toEqual({
      status: 'SUCCESS',
      record_count: 0,
      sync_run_id: claimedRunId,
    });
    expect(database.prepare(`
      SELECT status, policy_satisfied
      FROM reconciliation_runs
      WHERE source_system_id = 'worker-source'
    `).get()).toEqual({
      status: 'SUCCESS',
      policy_satisfied: 1,
    });
  });

  it('does not reconcile from stale polling when the latest poll is incomplete', async () => {
    const { database, service } = createContext();
    database.exec(`
      INSERT INTO systems (id, name, type)
      VALUES
        ('worker-source', 'Worker Source', 'api'),
        ('worker-target', 'Worker Target', 'api');
      INSERT INTO entities (id, name, zod_schema)
      VALUES ('worker-entity', 'Worker Entity', '{}');
    `);
    service.register(definition, new Date('2026-01-10T10:30:00.000Z'));
    const logger = {
      info: vi.fn(),
      error: vi.fn(),
    };
    const worker = new SyncScheduleWorker(service, [definition], {
      owner: 'worker-a',
      now: new Date('2026-01-10T11:01:00.000Z'),
      logger,
      processClaim: async (claim) => {
        await database.sync.acquirePolling({
          pollingRunId: 'previous-worker-poll',
          system: {
            id: 'worker-source',
            name: 'Worker Source',
            connectionType: 'api',
          },
          entity: { id: 'worker-entity', name: 'Worker Entity', schema: {} },
          syncRunId: claim.id,
          failureName: 'Polling failed',
          emptySnapshotMessage: 'Polling was empty',
          allowEmptySnapshot: true,
          loadRecords: async () => [],
        });
        database.prepare(`
          INSERT INTO polling_runs (id, system_id, entity_id, status)
          VALUES (
            'incomplete-worker-poll',
            'worker-source',
            'worker-entity',
            'RUNNING'
          )
        `).run();
        return {
          pollingRunId: 'incomplete-worker-poll',
          reconciliation: {
            sourceSystemId: 'worker-source',
            targetSystemId: 'worker-target',
            entityId: 'worker-entity',
            matchedCount: 0,
            unmappedCount: 0,
            pendingManualReviewCount: 0,
            status: 'SUCCESS',
            policySatisfied: true,
          },
        };
      },
    });

    await expect(worker.run()).resolves.toBe(0);

    expect(database.prepare(`
      SELECT phase, lease_owner, lease_expires_at, error_message
      FROM sync_runs
    `).get()).toEqual({
      phase: 'PENDING_POLL',
      lease_owner: null,
      lease_expires_at: null,
      error_message: expect.any(String),
    });
    expect(database.prepare(`
      SELECT COUNT(*) AS count
      FROM reconciliation_runs
    `).get()).toEqual({ count: 0 });
    expect(logger.error).toHaveBeenCalledOnce();
  });

  it('requires completed reconciliation before actions are ready', async () => {
    const { database, service } = createContext();
    service.register(definition, new Date('2026-01-10T10:30:00.000Z'));
    const logger = {
      info: vi.fn(),
      error: vi.fn(),
    };
    const worker = new SyncScheduleWorker(service, [definition], {
      owner: 'worker-a',
      now: new Date('2026-01-10T11:01:00.000Z'),
      logger,
      processClaim: async (claim) => {
        database.exec(`
          INSERT INTO systems (id, name, type)
          VALUES ('worker-source', 'Worker Source', 'api')
          ON CONFLICT(id) DO NOTHING;
          INSERT INTO entities (id, name, zod_schema)
          VALUES ('worker-entity', 'Worker Entity', '{}')
          ON CONFLICT(id) DO NOTHING;
        `);
        await database.sync.acquirePolling({
          pollingRunId: 'actions-worker-poll',
          system: {
            id: 'worker-source',
            name: 'Worker Source',
            connectionType: 'api',
          },
          entity: { id: 'worker-entity', name: 'Worker Entity', schema: {} },
          syncRunId: claim.id,
          failureName: 'Polling failed',
          emptySnapshotMessage: 'Polling was empty',
          allowEmptySnapshot: true,
          loadRecords: async () => [],
        });
        database.sync.advanceSyncProcess({
          syncRunId: claim.id,
          leaseOwner: claim.leaseOwner,
          phase: 'RECONCILING',
          pollingRunId: 'actions-worker-poll',
        });
        database.sync.advanceSyncProcess({
          syncRunId: claim.id,
          leaseOwner: claim.leaseOwner,
          phase: 'ACTIONS_READY',
          pollingRunId: 'actions-worker-poll',
        });
      },
    });

    await expect(worker.run()).resolves.toBe(0);
    expect(database.prepare(`
      SELECT phase, lease_owner
      FROM sync_runs
    `).get()).toEqual({
      phase: 'PENDING_POLL',
      lease_owner: null,
    });
    expect(logger.error).toHaveBeenCalledOnce();
  });

  it('does not mark an unprocessed claim as actions ready', async () => {
    const { database, service } = createContext();
    service.register(definition, new Date('2026-01-10T10:30:00.000Z'));
    const logger = {
      info: vi.fn(),
      error: vi.fn(),
    };
    const worker = new SyncScheduleWorker(service, [definition], {
      owner: 'worker-a',
      now: new Date('2026-01-10T11:01:00.000Z'),
      logger,
      processClaim: async () => undefined,
    });

    await expect(worker.run()).resolves.toBe(0);

    expect(database.prepare(`
      SELECT phase, lease_owner
      FROM sync_runs
    `).get()).toEqual({
      phase: 'PENDING_POLL',
      lease_owner: null,
    });
    expect(logger.error).toHaveBeenCalledOnce();
  });

  it('claims a required-once schedule only after bootstrap succeeds', async () => {
    const { database, service } = createContext();
    const requiredDefinition = {
      ...definition,
      bootstrapPolicy: 'required-once' as const,
      processName: 'worker-required-bootstrap',
    };
    service.register(
      requiredDefinition,
      new Date('2026-01-10T10:30:00.000Z'),
    );
    const processClaim = vi.fn(async (claim: SyncRunClaim) => {
      return await completeClaimLifecycle(database, claim, 'required');
    });

    const blocked = await new SyncScheduleWorker(
      service,
      [requiredDefinition],
      {
        owner: 'worker-a',
        now: new Date('2026-01-10T11:01:00.000Z'),
        processClaim,
      },
    ).run();
    database.prepare(`
      INSERT INTO sync_bootstrap_runs (
        id, process_name, source_system_id, target_system_id,
        entity_id, sync_run_id, status
      ) VALUES (
        'worker-bootstrap', 'worker-required-bootstrap',
        'system-source', 'system-target', 'entity-record',
        'worker-bootstrap-sync', 'SUCCESS'
      )
    `).run();
    const activated = await new SyncScheduleWorker(
      service,
      [requiredDefinition],
      {
        owner: 'worker-b',
        now: new Date('2026-01-10T11:01:00.000Z'),
        processClaim,
      },
    ).run();

    expect(blocked).toBe(0);
    expect(activated).toBe(1);
    expect(processClaim).toHaveBeenCalledOnce();
  });

  it('isolates a worker failure and retries the same durable occurrence', async () => {
    const { database, service } = createContext();
    service.register(definition, new Date('2026-01-10T10:30:00.000Z'));
    const processClaim = vi.fn()
      .mockRejectedValueOnce(new Error('poll transport unavailable'))
      .mockImplementationOnce(async (claim: SyncRunClaim) => {
        return await completeClaimLifecycle(database, claim, 'retry');
      });
    const logger = {
      info: vi.fn(),
      error: vi.fn(),
    };
    const firstWorker = new SyncScheduleWorker(service, [definition], {
      owner: 'worker-a',
      now: new Date('2026-01-10T11:01:00.000Z'),
      processClaim,
      logger,
    });
    const failedClaim = await firstWorker.run();
    const secondWorker = new SyncScheduleWorker(service, [definition], {
      owner: 'worker-b',
      now: new Date('2026-01-10T11:02:00.000Z'),
      processClaim,
      logger,
    });
    const retriedClaim = await secondWorker.run();

    expect(failedClaim).toBe(0);
    expect(retriedClaim).toBe(1);
    expect(processClaim).toHaveBeenCalledTimes(2);
    expect(processClaim.mock.calls[1]?.[0]).toMatchObject({
      id: processClaim.mock.calls[0]?.[0].id,
      scheduledOccurrenceAt: '2026-01-10T11:00:00.000Z',
      triggerId: processClaim.mock.calls[0]?.[0].triggerId,
      attempts: 2,
    });
    expect(logger.error).toHaveBeenCalledOnce();
  });

  it('renews a claim while the worker callback is still running', async () => {
    vi.useFakeTimers();
    const { service } = createContext();
    const startedAt = new Date('2026-01-10T11:01:00.000Z');
    vi.setSystemTime(startedAt);
    service.register(definition, new Date('2026-01-10T10:30:00.000Z'));
    let finish!: () => void;
    const running = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const worker = new SyncScheduleWorker(service, [definition], {
      owner: 'worker-a',
      clock: () => new Date(),
      leaseDurationMs: 1_000,
      processClaim: async () => {
        await running;
        return undefined;
      },
    });

    const result = worker.run();
    await vi.advanceTimersByTimeAsync(1_200);
    const competingClaim = service.claimDue(definition.processName, {
      owner: 'worker-b',
      now: new Date(),
      leaseDurationMs: 1_000,
    });
    finish();
    await result;
    vi.useRealTimers();

    expect(competingClaim).toBeUndefined();
  });

  it('aborts processing when it loses the durable lease', async () => {
    vi.useFakeTimers();
    const { service } = createContext();
    service.register(definition, new Date('2026-01-10T10:30:00.000Z'));
    vi.setSystemTime(new Date('2026-01-10T11:01:00.000Z'));
    vi.spyOn(service, 'renewLease').mockImplementation(() => {
      throw new Error('lease lost');
    });
    let processAborted = false;
    const worker = new SyncScheduleWorker(service, [definition], {
      owner: 'worker-a',
      clock: () => new Date(),
      leaseDurationMs: 1_000,
      processClaim: async (_claim, signal) => {
        await new Promise<void>((resolve) => {
          signal.addEventListener('abort', () => {
            processAborted = true;
            resolve();
          }, { once: true });
        });
        return undefined;
      },
    });

    const result = worker.run();
    await vi.advanceTimersByTimeAsync(400);
    await result;
    vi.useRealTimers();

    expect(processAborted).toBe(true);
  });

  it('does not emit record payload values in normal failure logs', async () => {
    const { service } = createContext();
    service.register(definition, new Date('2026-01-10T10:30:00.000Z'));
    const logger = {
      info: vi.fn(),
      error: vi.fn(),
    };
    const worker = new SyncScheduleWorker(service, [definition], {
      owner: 'worker-a',
      now: new Date('2026-01-10T11:01:00.000Z'),
      processClaim: async () => {
        throw new Error(
          'Invalid payload for Jane Doe at jane.doe@example.test',
        );
      },
      logger,
    });

    await worker.run();

    const logText = logger.error.mock.calls
      .flatMap((call) => call.map(String))
      .join(' ');
    expect(logText).toContain('FAILED');
    expect(logText).toContain('UNEXPECTED_ERROR');
    expect(logText).not.toContain('Jane Doe');
    expect(logText).not.toContain('jane.doe@example.test');
  });

  it('does not log sensitive structured failure metadata', async () => {
    const { service } = createContext();
    service.register(definition, new Date('2026-01-10T10:30:00.000Z'));
    const logger = {
      info: vi.fn(),
      error: vi.fn(),
    };
    const sensitiveError = new Error('private');
    Object.assign(sensitiveError, {
      name: 'JaneDoeError',
      reason: 'JANE_DOE',
    });
    const worker = new SyncScheduleWorker(service, [definition], {
      owner: 'worker-a',
      now: new Date('2026-01-10T11:01:00.000Z'),
      processClaim: async () => {
        throw sensitiveError;
      },
      logger,
    });

    await worker.run();

    const logText = logger.error.mock.calls.flat().map(String).join(' ');
    expect(logText).toContain('UNEXPECTED_ERROR');
    expect(logText).not.toContain('JaneDoeError');
    expect(logText).not.toContain('JANE_DOE');
  });
});
