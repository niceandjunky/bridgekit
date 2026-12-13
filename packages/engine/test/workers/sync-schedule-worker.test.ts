// SPDX-License-Identifier: Apache-2.0
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  SyncClaimProcessResult,
  SyncRunClaim,
} from '../../src/contracts/sync-schedule.js';
import {
  createSqliteAsyncAppPersistence,
  initializeDatabase,
} from '../../src/persistence/database.js';
import type { DatabaseConnection } from '../../src/persistence/database.js';
import { SyncScheduleService } from '../../src/sync/schedule.js';
import { AsyncSyncScheduleService } from '../../src/sync/async-schedule.js';
import {
  createLocalSyncBootstrapOperatorPersistenceGateway,
  SyncBootstrapOperatorService,
} from '../../src/sync/bootstrap-operator.js';
import {
  runSyncScheduleWorker,
  SyncScheduleWorker,
} from '../../src/workers/sync-schedule-worker.js';

const databases: DatabaseConnection[] = [];
const directories: string[] = [];

afterEach(() => {
  for (const database of databases.splice(0)) {
    if (database.open) {
      database.close();
    }
  }
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

it('does not open external database sockets in Mock Outbound Mode', async () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'bridgekit-sync-worker-'));
  directories.push(directory);
  const databaseSessionModule = `data:text/javascript,${
    encodeURIComponent(`
      export async function createDatabaseAdapter() {
        throw new Error('Mock Outbound Mode opened an external database');
      }
    `)
  }`;

  await expect(runSyncScheduleWorker({
    dbPath: path.join(directory, 'app.db'),
    driver: 'sqlite',
    schedules: [],
    systemConnections: {
      source: {
        type: 'postgres',
        connectionString:
          'postgres://bridgekit:secret@source.example.test/bridgekit',
        tls: {
          enabled: false,
          rejectUnauthorized: true,
        },
        pool: {
          maxConnections: 5,
          acquisitionTimeoutMs: 5000,
          idleTimeoutMs: 30000,
        },
      },
    },
    systemConnectionAvailability: {
      source: { status: 'connected' },
    },
    mockOutbound: true,
    externalDatabaseSessionModule: databaseSessionModule,
  })).resolves.toBe(0);
});

it('passes focused async Sync Persistence to process modules', async () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'bridgekit-sync-worker-'));
  directories.push(directory);
  const databasePath = path.join(directory, 'app.db');
  const initialDatabase = initializeDatabase(databasePath);
  new SyncScheduleService(initialDatabase).register(
    definition,
    new Date('2000-01-01T00:00:00.000Z'),
  );
  initialDatabase.close();

  const observationsKey =
    '__bridgekitSyncWorkerFocusedPersistenceObservations';
  const observations = globalThis as typeof globalThis & {
    [observationsKey]?: string[][];
  };
  observations[observationsKey] = [];
  try {
    const bootstrapProcessModule = createPersistenceObservationModule(
      observationsKey,
      'processSyncBootstrap',
      'Bootstrap',
    );
    const syncProcessModule = createPersistenceObservationModule(
      observationsKey,
      'processSyncClaim',
      'Claim',
    );

    await expect(runSyncScheduleWorker({
      dbPath: databasePath,
      driver: 'sqlite',
      schedules: [definition],
      systemConnections: {},
      bootstrapProcessModule,
      syncProcessModule,
    })).resolves.toBe(0);

    expect(observations[observationsKey]).toEqual([
      ['Bootstrap', 'sync'],
      ['Claim', 'sync'],
    ]);
  } finally {
    delete observations[observationsKey];
  }
});

function createPersistenceObservationModule(
  observationsKey: string,
  exportName: 'processSyncBootstrap' | 'processSyncClaim',
  label: string,
): string {
  return `data:text/javascript,${encodeURIComponent(`
    export async function ${exportName}(persistence) {
      globalThis[${JSON.stringify(observationsKey)}].push([
        ${JSON.stringify(label)},
        ...Object.keys(persistence).sort(),
      ]);
    }
  `)}`;
}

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
  it('advances schedules through the async APP persistence facade', async () => {
    const database = initializeDatabase(':memory:');
    databases.push(database);
    const persistence = createSqliteAsyncAppPersistence(database);
    const service = new AsyncSyncScheduleService(persistence);
    await service.register(
      definition,
      new Date('2026-01-10T10:30:00.000Z'),
    );
    const processClaim = vi.fn(async (claim: SyncRunClaim) => {
      return await completeClaimLifecycle(
        database,
        claim,
        'async-persistence',
      );
    });

    await expect(new SyncScheduleWorker(service, [definition], {
      owner: 'async-worker',
      now: new Date('2026-01-10T11:01:00.000Z'),
      processClaim,
    }).run()).resolves.toBe(1);

    expect(processClaim).toHaveBeenCalledOnce();
    expect(database.prepare(`
      SELECT phase, lease_owner
      FROM sync_runs
    `).get()).toEqual({
      phase: 'ACTIONS_READY',
      lease_owner: 'async-worker',
    });
  });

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

  it('does not invoke Bootstrap work while operator start is pending', async () => {
    const { database, service } = createContext();
    const requiredDefinition = {
      ...definition,
      processName: 'worker-awaiting-bootstrap',
      bootstrapPolicy: 'required-once' as const,
    };
    service.register(
      requiredDefinition,
      new Date('2026-01-10T10:30:00.000Z'),
    );
    const processBootstrap = vi.fn();
    const processClaim = vi.fn();

    await expect(new SyncScheduleWorker(service, [requiredDefinition], {
      owner: 'worker-a',
      now: new Date('2026-01-10T11:01:00.000Z'),
      processBootstrap,
      processClaim,
    }).run()).resolves.toBe(0);

    expect(processBootstrap).not.toHaveBeenCalled();
    expect(processClaim).not.toHaveBeenCalled();
    expect(database.sync.inspectBootstrap({
      processName: requiredDefinition.processName,
    })).toMatchObject({
      phase: 'AWAITING_START',
    });
    expect(database.sync.inspectSyncSchedule({
      processName: requiredDefinition.processName,
    }).bootstrapGate).toEqual({
      policy: 'required-once',
      required: true,
    });
  });

  it('persists operator admission before the first contribution pass', async () => {
    const { database, service } = createContext();
    const requiredDefinition = {
      ...definition,
      processName: 'worker-first-pass-bootstrap',
      bootstrapPolicy: 'required-once' as const,
    };
    const processBootstrap = vi.fn();

    await expect(new SyncScheduleWorker(service, [requiredDefinition], {
      owner: 'worker-a',
      now: new Date('2026-01-10T11:01:00.000Z'),
      processBootstrap,
      processClaim: vi.fn(),
    }).run()).resolves.toBe(0);

    expect(processBootstrap).not.toHaveBeenCalled();
    expect(database.sync.inspectBootstrap({
      processName: requiredDefinition.processName,
    }).phase).toBe('AWAITING_START');
  });

  it('resumes a durably started Bootstrap after a worker restart', async () => {
    const directory = mkdtempSync(path.join(
      tmpdir(),
      'bridgekit-worker-bootstrap-',
    ));
    directories.push(directory);
    const databasePath = path.join(directory, 'app.db');
    const requiredDefinition = {
      ...definition,
      processName: 'worker-restarted-bootstrap',
      bootstrapPolicy: 'required-once' as const,
    };
    const firstDatabase = initializeDatabase(databasePath);
    databases.push(firstDatabase);
    new SyncScheduleService(firstDatabase).register(
      requiredDefinition,
      new Date('2026-01-10T10:30:00.000Z'),
    );
    const waiting = firstDatabase.sync.inspectBootstrap({
      processName: requiredDefinition.processName,
    });
    const started = await new SyncBootstrapOperatorService(
      createLocalSyncBootstrapOperatorPersistenceGateway(firstDatabase.sync),
    ).execute({
      kind: 'START',
      processName: requiredDefinition.processName,
      bootstrapRunId: waiting.bootstrapRunId,
      expectedRevision: waiting.revision,
    });
    expect(started).toMatchObject({ ok: true });
    firstDatabase.close();

    const restartedDatabase = initializeDatabase(databasePath);
    databases.push(restartedDatabase);
    const restartedService = new SyncScheduleService(restartedDatabase);
    const processBootstrap = vi.fn(async () => {
      expect(restartedDatabase.sync.getLatestBootstrapRun(
        requiredDefinition.processName,
      )).toMatchObject({
        id: waiting.bootstrapRunId,
        status: 'BOOTSTRAPPING',
      });
    });
    const processClaim = vi.fn();

    await expect(new SyncScheduleWorker(
      restartedService,
      [requiredDefinition],
      {
        owner: 'worker-b',
        now: new Date('2026-01-10T11:01:00.000Z'),
        processBootstrap,
        processClaim,
      },
    ).run()).resolves.toBe(0);

    expect(processBootstrap).toHaveBeenCalledOnce();
    expect(processClaim).not.toHaveBeenCalled();
  });

  it('resumes admitted work without waiting for unrelated Bootstrap starts', async () => {
    const { database, service } = createContext();
    const admittedDefinition = {
      ...definition,
      processName: 'worker-admitted-bootstrap',
      bootstrapPolicy: 'required-once' as const,
    };
    const waitingDefinition = {
      ...definition,
      processName: 'worker-unrelated-waiting-bootstrap',
      bootstrapPolicy: 'required-once' as const,
    };
    service.register(
      admittedDefinition,
      new Date('2026-01-10T10:00:00.000Z'),
    );
    service.register(
      waitingDefinition,
      new Date('2026-01-10T10:00:00.000Z'),
    );
    const waiting = database.sync.inspectBootstrap({
      processName: admittedDefinition.processName,
    });
    const started = await new SyncBootstrapOperatorService(
      createLocalSyncBootstrapOperatorPersistenceGateway(database.sync),
    ).execute({
      kind: 'START',
      processName: admittedDefinition.processName,
      bootstrapRunId: waiting.bootstrapRunId,
      expectedRevision: waiting.revision,
    });
    if (!started.ok) throw started.error;
    const processBootstrap = vi.fn();

    await new SyncScheduleWorker(
      service,
      [admittedDefinition, waitingDefinition],
      {
        owner: 'worker-a',
        now: new Date('2026-01-10T11:01:00.000Z'),
        processBootstrap,
        processClaim: vi.fn(),
      },
    ).run();

    expect(processBootstrap).toHaveBeenCalledOnce();
    expect(processBootstrap).toHaveBeenCalledWith(
      admittedDefinition.processName,
    );
  });

  it('retries an already-authorized Bootstrap without another start', async () => {
    const { database, service } = createContext();
    const requiredDefinition = {
      ...definition,
      processName: 'worker-retry-bootstrap',
      bootstrapPolicy: 'required-once' as const,
    };
    service.register(
      requiredDefinition,
      new Date('2026-01-10T10:30:00.000Z'),
    );
    const waiting = database.sync.inspectBootstrap({
      processName: requiredDefinition.processName,
    });
    const started = await new SyncBootstrapOperatorService(
      createLocalSyncBootstrapOperatorPersistenceGateway(database.sync),
    ).execute({
      kind: 'START',
      processName: requiredDefinition.processName,
      bootstrapRunId: waiting.bootstrapRunId,
      expectedRevision: waiting.revision,
    });
    if (!started.ok) throw started.error;
    const processBootstrap = vi.fn()
      .mockImplementationOnce(async () => {
        const admitted = database.sync.inspectBootstrap({
          processName: requiredDefinition.processName,
        });
        database.sync.failBootstrap({
          processName: requiredDefinition.processName,
          bootstrapRunId: admitted.bootstrapRunId,
          expectedRevision: admitted.revision,
          message: 'retryable Bootstrap failure',
        });
        throw new Error('retryable Bootstrap failure');
      })
      .mockResolvedValueOnce(undefined);
    const processClaim = vi.fn();

    await new SyncScheduleWorker(service, [requiredDefinition], {
      owner: 'worker-a',
      now: new Date('2026-01-10T11:01:00.000Z'),
      processBootstrap,
      processClaim,
    }).run();
    await new SyncScheduleWorker(service, [requiredDefinition], {
      owner: 'worker-b',
      now: new Date('2026-01-10T11:02:00.000Z'),
      processBootstrap,
      processClaim,
    }).run();

    expect(processBootstrap).toHaveBeenCalledTimes(2);
    expect(processClaim).not.toHaveBeenCalled();
    expect(database.sync.inspectBootstrap({
      processName: requiredDefinition.processName,
    })).toMatchObject({
      bootstrapRunId: waiting.bootstrapRunId,
      phase: 'FAILED',
    });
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

  it('requires completed polling evidence before actions are ready', async () => {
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
      processClaim: async () => ({
        pollingRunId: 'missing-actions-worker-poll',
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
      }),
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
    const competing = service.advance(definition, {
      owner: 'worker-b',
      now: new Date(),
      leaseDurationMs: 1_000,
      processClaim: vi.fn(),
    });
    await expect(competing).resolves.toEqual({
      status: 'IDLE',
      processName: definition.processName,
    });
    finish();
    await result;
    vi.useRealTimers();
  });

  it('aborts processing when it loses the durable lease', async () => {
    vi.useFakeTimers();
    const { database, service } = createContext();
    service.register(definition, new Date('2026-01-10T10:30:00.000Z'));
    vi.setSystemTime(new Date('2026-01-10T11:01:00.000Z'));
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
    database.prepare(`
      UPDATE sync_runs
      SET lease_owner = 'worker-b',
          lease_expires_at = '2026-01-10T11:06:00.000Z'
    `).run();
    database.prepare(`
      UPDATE sync_schedules
      SET lease_owner = 'worker-b',
          lease_expires_at = '2026-01-10T11:06:00.000Z'
    `).run();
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
