// SPDX-License-Identifier: Apache-2.0
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createSqliteAsyncAppPersistence,
  initializeDatabase,
  openSyncPersistence,
} from '../../src/persistence/database.js';
import type {
  DatabaseConnection,
} from '../../src/persistence/database.js';
import { SyncScheduleService } from '../../src/sync/schedule.js';
import {
  LegacySyncSchedulePersistence,
} from '../../src/persistence/legacy-sync-schedule.js';
import { AsyncSyncScheduleService } from '../../src/sync/async-schedule.js';
import {
  createRemoteSyncPersistence,
} from '../../src/persistence/remote-sync-persistence.js';
import type {
  AsyncEntityPersistenceDatabase,
} from '../../src/contracts/entity-persistence.js';
import {
  withTestTransaction,
} from '../support/transactional-persistence.js';
import {
  createLocalSyncBootstrapOperatorPersistenceGateway,
  SyncBootstrapOperatorService,
} from '../../src/sync/bootstrap-operator.js';
import type {
  SyncClaimProcessResult,
  SyncRunClaim,
  SyncScheduleAdvancementOptions,
  SyncScheduleAdvancementOutcome,
  SyncScheduleDefinition,
  SyncScheduleRegistrar,
} from '../../src/contracts/sync-schedule.js';
import {
  syncScheduleDefinitionSchema,
} from '../../src/contracts/sync-schedule.js';
import {
  liveAppDatabaseCases,
  openTestAppPersistence,
} from '../support/live-app-database.js';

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

function createService(): SyncScheduleService {
  const database = initializeDatabase(':memory:');
  databases.push(database);
  return new SyncScheduleService(database);
}

type AdvancementAdapter = 'synchronous' | 'asynchronous';

interface AdvancementHarness {
  readonly database: DatabaseConnection;
  register(
    definition: SyncScheduleDefinition,
    now: Date,
  ): Promise<unknown>;
  advance(
    definition: SyncScheduleDefinition,
    options: SyncScheduleAdvancementOptions,
  ): Promise<SyncScheduleAdvancementOutcome>;
}

function createAdvancementDefinition(
  processName: string,
  overrides: Partial<Pick<
    SyncScheduleDefinition,
    'bootstrapPolicy' | 'recurrence'
  >> = {},
): SyncScheduleDefinition {
  return {
    processName,
    sourceSystem: 'source',
    recurrence: { type: 'hourly', minute: 0 },
    timeZone: 'UTC',
    ...overrides,
  };
}

function createAdvancementHarness(
  adapter: AdvancementAdapter,
): AdvancementHarness {
  const database = initializeDatabase(':memory:');
  databases.push(database);
  if (adapter === 'synchronous') {
    const service = new SyncScheduleService(database);
    return {
      database,
      register: async (definition, now) => service.register(definition, now),
      advance: (definition, options) => service.advance(definition, options),
    };
  }
  const service = new AsyncSyncScheduleService(
    createSqliteAsyncAppPersistence(database),
  );
  return {
    database,
    register: (definition, now) => service.register(definition, now),
    advance: (definition, options) => service.advance(definition, options),
  };
}

function recordBootstrapRun(
  database: DatabaseConnection,
  processName: string,
  status: 'BOOTSTRAPPING' | 'AWAITING_REVIEW' | 'AWAITING_ACTIVATION'
    | 'SUCCESS' | 'FAILED',
  id: string,
): void {
  database.prepare(`
    INSERT INTO sync_bootstrap_runs (
      id, process_name, source_system_id, target_system_id,
      entity_id, sync_run_id, status
    ) VALUES (?, ?, 'system-source', 'system-target',
      'entity-record', ?, ?)
  `).run(id, processName, `sync-${id}`, status);
}

async function publishProcessingEvidence(
  database: DatabaseConnection,
  claim: SyncRunClaim,
  pollingRunId: string,
): Promise<SyncClaimProcessResult> {
  database.exec(`
    INSERT INTO systems (id, name, type)
    VALUES
      ('schedule-source', 'Schedule Source', 'api'),
      ('schedule-target', 'Schedule Target', 'api')
    ON CONFLICT(id) DO NOTHING;
    INSERT INTO entities (id, name, zod_schema)
    VALUES ('schedule-entity', 'Schedule Entity', '{}')
    ON CONFLICT(id) DO NOTHING;
  `);
  await database.sync.acquirePolling({
    pollingRunId,
    system: {
      id: 'schedule-source',
      name: 'Schedule Source',
      connectionType: 'api',
    },
    entity: {
      id: 'schedule-entity',
      name: 'Schedule Entity',
      schema: {},
    },
    syncRunId: claim.id,
    failureName: 'Polling failed',
    emptySnapshotMessage: 'Polling was empty',
    allowEmptySnapshot: true,
    loadRecords: async () => [],
  });
  return {
    pollingRunId,
    reconciliation: {
      sourceSystemId: 'schedule-source',
      targetSystemId: 'schedule-target',
      entityId: 'schedule-entity',
      matchedCount: 0,
      unmappedCount: 0,
      pendingManualReviewCount: 0,
      status: 'SUCCESS',
      policySatisfied: true,
    },
  };
}

describe.each<AdvancementAdapter>([
  'synchronous',
  'asynchronous',
])('Sync Schedule advancement contract: %s APP Persistence', (adapter) => {
  it('hands a successfully completed claim to downstream work', async () => {
    const harness = createAdvancementHarness(adapter);
    const definition = createAdvancementDefinition(
      `contract-actions-ready-${adapter}`,
    );
    await harness.register(
      definition,
      new Date('2026-01-10T10:30:00.000Z'),
    );

    const outcome = await harness.advance(definition, {
      owner: 'worker-a',
      now: new Date('2026-01-10T11:01:00.000Z'),
      processClaim: async (claim) => publishProcessingEvidence(
        harness.database,
        claim,
        `contract-success-${adapter}`,
      ),
    });

    expect(outcome).toMatchObject({
      status: 'ACTIONS_READY',
      processName: definition.processName,
      scheduledOccurrenceAt: '2026-01-10T11:00:00.000Z',
      attempts: 1,
    });
    if (outcome.status !== 'ACTIONS_READY') {
      throw new Error(`Expected ACTIONS_READY, received ${outcome.status}`);
    }
    expect(harness.database.prepare(`
      SELECT phase, attempts, lease_owner, completed_at
      FROM sync_runs
      WHERE id = ?
    `).get(outcome.runId)).toEqual({
      phase: 'ACTIONS_READY',
      attempts: 1,
      lease_owner: 'worker-a',
      completed_at: null,
    });
    expect(harness.database.sync.inspectSyncSchedule({
      processName: definition.processName,
    })).toMatchObject({
      activeRunId: outcome.runId,
      lastOccurrenceAt: '2026-01-10T11:00:00.000Z',
      nextDueAt: '2026-01-10T12:00:00.000Z',
    });

  });

  it('keeps a future schedule idle without claiming a run', async () => {
    const harness = createAdvancementHarness(adapter);
    const definition = createAdvancementDefinition(
      `contract-idle-${adapter}`,
      { recurrence: { type: 'hourly', minute: 15 } },
    );
    await harness.register(
      definition,
      new Date('2026-01-10T10:00:00.000Z'),
    );
    const processClaim = vi.fn();

    await expect(harness.advance(definition, {
      owner: 'worker-a',
      now: new Date('2026-01-10T10:10:00.000Z'),
      processClaim,
    })).resolves.toEqual({
      status: 'IDLE',
      processName: definition.processName,
    });

    expect(processClaim).not.toHaveBeenCalled();
    expect(harness.database.prepare(`
      SELECT COUNT(*) AS count
      FROM sync_runs
    `).get()).toEqual({ count: 0 });
    const schedule = harness.database.sync.inspectSyncSchedule({
      processName: definition.processName,
    });
    expect(schedule).toMatchObject({
      nextDueAt: '2026-01-10T10:15:00.000Z',
    });
    expect(schedule).not.toHaveProperty('activeRunId');
    expect(schedule).not.toHaveProperty('lastOccurrenceAt');
  });

  it('gates required-once schedules before Bootstrap succeeds', async () => {
    const harness = createAdvancementHarness(adapter);
    const definition = createAdvancementDefinition(
      `contract-bootstrap-gate-${adapter}`,
      { bootstrapPolicy: 'required-once' },
    );
    const processClaim = vi.fn();

    await expect(harness.advance(definition, {
      owner: 'worker-a',
      now: new Date('2026-01-10T11:00:00.000Z'),
      processClaim,
    })).resolves.toEqual({
      status: 'BOOTSTRAP_GATED',
      processName: definition.processName,
    });

    expect(processClaim).not.toHaveBeenCalled();
    expect(harness.database.prepare(`
      SELECT status, schedule_was_enabled
      FROM sync_bootstrap_runs
      WHERE process_name = ?
    `).get(definition.processName)).toEqual({
      status: 'AWAITING_START',
      schedule_was_enabled: 1,
    });
    expect(harness.database.prepare(`
      SELECT COUNT(*) AS count
      FROM sync_runs
    `).get()).toEqual({ count: 0 });
    const schedule = harness.database.sync.inspectSyncSchedule({
      processName: definition.processName,
    });
    expect(schedule).toMatchObject({
      enabled: false,
      bootstrapGate: {
        policy: 'required-once',
        required: true,
      },
    });
    expect(schedule).not.toHaveProperty('activeRunId');
  });

  it('keeps an actions-ready run active for downstream work', async () => {
    const harness = createAdvancementHarness(adapter);
    const definition = createAdvancementDefinition(
      `contract-downstream-${adapter}`,
    );
    await harness.register(
      definition,
      new Date('2026-01-10T10:30:00.000Z'),
    );
    const ready = await harness.advance(definition, {
      owner: 'worker-a',
      now: new Date('2026-01-10T11:01:00.000Z'),
      processClaim: async (claim) => publishProcessingEvidence(
        harness.database,
        claim,
        `contract-downstream-ready-${adapter}`,
      ),
    });
    if (ready.status !== 'ACTIONS_READY') {
      throw new Error(`Expected ACTIONS_READY, received ${ready.status}`);
    }
    const processClaim = vi.fn();

    await expect(harness.advance(definition, {
      owner: 'worker-b',
      now: new Date('2026-01-11T12:00:00.000Z'),
      processClaim,
    })).resolves.toEqual({
      status: 'DOWNSTREAM_ACTIVE',
      processName: definition.processName,
      runId: ready.runId,
      scheduledOccurrenceAt: '2026-01-10T11:00:00.000Z',
      triggerId: ready.triggerId,
    });

    expect(processClaim).not.toHaveBeenCalled();
    expect(harness.database.prepare(`
      SELECT phase, attempts, lease_owner, completed_at
      FROM sync_runs
      WHERE id = ?
    `).get(ready.runId)).toEqual({
      phase: 'ACTIONS_READY',
      attempts: 1,
      lease_owner: 'worker-a',
      completed_at: null,
    });
    expect(harness.database.sync.inspectSyncSchedule({
      processName: definition.processName,
    })).toMatchObject({
      activeRunId: ready.runId,
      lastOccurrenceAt: '2026-01-10T11:00:00.000Z',
      nextDueAt: '2026-01-10T12:00:00.000Z',
    });
  });

  it('releases a callback failure for the same occurrence retry', async () => {
    const harness = createAdvancementHarness(adapter);
    const definition = createAdvancementDefinition(
      `contract-callback-retry-${adapter}`,
    );
    await harness.register(
      definition,
      new Date('2026-01-10T10:30:00.000Z'),
    );

    const outcome = await harness.advance(definition, {
      owner: 'worker-a',
      now: new Date('2026-01-10T11:01:00.000Z'),
      processClaim: async () => {
        throw new Error(
          'Jane Doe at jane.doe@example.test sent token secret-123',
        );
      },
    });

    expect(outcome).toMatchObject({
      status: 'RETRY_RELEASED',
      processName: definition.processName,
      scheduledOccurrenceAt: '2026-01-10T11:00:00.000Z',
      attempts: 1,
      errorCategory: 'UNEXPECTED_ERROR',
    });
    if (outcome.status !== 'RETRY_RELEASED') {
      throw new Error(`Expected RETRY_RELEASED, received ${outcome.status}`);
    }
    expect(harness.database.prepare(`
      SELECT phase, attempts, lease_owner, lease_expires_at, error_message
      FROM sync_runs
      WHERE id = ?
    `).get(outcome.runId)).toEqual({
      phase: 'PENDING_POLL',
      attempts: 1,
      lease_owner: null,
      lease_expires_at: null,
      error_message: 'UNEXPECTED_ERROR',
    });
    expect(harness.database.sync.inspectSyncSchedule({
      processName: definition.processName,
    })).toMatchObject({
      activeRunId: outcome.runId,
      lastOccurrenceAt: '2026-01-10T11:00:00.000Z',
      nextDueAt: '2026-01-10T12:00:00.000Z',
    });

    const retried = await harness.advance(definition, {
      owner: 'worker-b',
      now: new Date('2026-01-10T11:02:00.000Z'),
      processClaim: async (claim) => publishProcessingEvidence(
        harness.database,
        claim,
        `contract-callback-retry-poll-${adapter}`,
      ),
    });
    expect(retried).toMatchObject({
      status: 'ACTIONS_READY',
      runId: outcome.runId,
      scheduledOccurrenceAt: outcome.scheduledOccurrenceAt,
      triggerId: outcome.triggerId,
      attempts: 2,
    });
    expect(harness.database.prepare(`
      SELECT phase, attempts, lease_owner, error_message
      FROM sync_runs
      WHERE id = ?
    `).get(outcome.runId)).toEqual({
      phase: 'ACTIONS_READY',
      attempts: 2,
      lease_owner: 'worker-b',
      error_message: 'UNEXPECTED_ERROR',
    });
  });

  it('releases a claim when processing evidence is missing', async () => {
    const harness = createAdvancementHarness(adapter);
    const definition = createAdvancementDefinition(
      `contract-missing-evidence-${adapter}`,
    );
    await harness.register(
      definition,
      new Date('2026-01-10T10:30:00.000Z'),
    );

    const outcome = await harness.advance(definition, {
      owner: 'worker-a',
      now: new Date('2026-01-10T11:01:00.000Z'),
      processClaim: vi.fn(),
    });

    expect(outcome).toMatchObject({
      status: 'RETRY_RELEASED',
      processName: definition.processName,
      scheduledOccurrenceAt: '2026-01-10T11:00:00.000Z',
      attempts: 1,
      errorCategory: 'UNEXPECTED_ERROR',
    });
    if (outcome.status !== 'RETRY_RELEASED') {
      throw new Error(`Expected RETRY_RELEASED, received ${outcome.status}`);
    }
    expect(harness.database.prepare(`
      SELECT phase, attempts, lease_owner, lease_expires_at, error_message
      FROM sync_runs
      WHERE id = ?
    `).get(outcome.runId)).toEqual({
      phase: 'PENDING_POLL',
      attempts: 1,
      lease_owner: null,
      lease_expires_at: null,
      error_message: 'UNEXPECTED_ERROR',
    });
    expect(harness.database.sync.inspectSyncSchedule({
      processName: definition.processName,
    })).toMatchObject({
      activeRunId: outcome.runId,
      lastOccurrenceAt: '2026-01-10T11:00:00.000Z',
      nextDueAt: '2026-01-10T12:00:00.000Z',
    });
  });

  it('fences a claim that loses its lease before polling', async () => {
    const harness = createAdvancementHarness(adapter);
    const definition = createAdvancementDefinition(
      `contract-lease-loss-${adapter}`,
    );
    await harness.register(
      definition,
      new Date('2026-01-10T10:30:00.000Z'),
    );
    let clockReads = 0;
    const processClaim = vi.fn();

    const outcome = await harness.advance(definition, {
      owner: 'worker-a',
      clock: () => {
        clockReads += 1;
        return new Date(
          clockReads === 1
            ? '2026-01-10T11:01:00.000Z'
            : '2026-01-10T11:01:02.000Z',
        );
      },
      leaseDurationMs: 1_000,
      processClaim,
    });

    expect(outcome).toMatchObject({
      status: 'LEASE_LOST',
      processName: definition.processName,
    });
    if (outcome.status !== 'LEASE_LOST') {
      throw new Error(`Expected LEASE_LOST, received ${outcome.status}`);
    }
    expect(processClaim).not.toHaveBeenCalled();
    expect(harness.database.prepare(`
      SELECT phase, attempts, lease_owner, lease_expires_at, error_message
      FROM sync_runs
      WHERE id = ?
    `).get(outcome.runId)).toEqual({
      phase: 'PENDING_POLL',
      attempts: 1,
      lease_owner: 'worker-a',
      lease_expires_at: '2026-01-10T11:01:01.000Z',
      error_message: null,
    });
    expect(harness.database.sync.inspectSyncSchedule({
      processName: definition.processName,
    })).toMatchObject({
      activeRunId: outcome.runId,
      lastOccurrenceAt: '2026-01-10T11:00:00.000Z',
      nextDueAt: '2026-01-10T12:00:00.000Z',
    });
  });
});

describe('SyncScheduleService', () => {
  it('registers through the canonical Sync Persistence operation', () => {
    const database = initializeDatabase(':memory:');
    databases.push(database);
    const register = vi.spyOn(database.sync, 'registerSyncSchedule');
    const definition = createAdvancementDefinition(
      'canonical-registration-delegation',
    );
    const now = new Date('2026-01-10T10:30:00.000Z');

    new SyncScheduleService({ sync: database.sync }).register(definition, now);

    expect(register).toHaveBeenCalledWith({
      ...definition,
      now,
    });
  });

  it('routes async registration and retry through canonical operations',
    async () => {
      const database = initializeDatabase(':memory:');
      databases.push(database);
      const register = vi.spyOn(
        database.sync,
        'registerSyncSchedule',
      );
      const lockSchedule = vi.spyOn(
        database.sync,
        'lockSyncSchedule',
      );
      const claimSchedule = vi.spyOn(
        database.sync,
        'claimSyncSchedule',
      );
      const retryRun = vi.spyOn(database.sync, 'retrySyncRun');
      const persistence = createSqliteAsyncAppPersistence(database);
      const definition = createAdvancementDefinition(
        'async-canonical-advancement-delegation',
      );
      const service = new AsyncSyncScheduleService(persistence);
      const now = new Date('2026-01-10T10:30:00.000Z');
      await service.register(definition, now);

      const outcome = await service.advance(definition, {
        owner: 'worker-a',
        now: new Date('2026-01-10T11:00:00.000Z'),
        processClaim: async () => {
          throw new Error('SOURCE_UNAVAILABLE');
        },
      });

      expect(register).toHaveBeenCalledWith({
        ...definition,
        now,
      });
      expect(lockSchedule).toHaveBeenCalledWith(definition.processName);
      expect(claimSchedule).toHaveBeenCalledWith({
        processName: definition.processName,
        leaseOwner: 'worker-a',
        now: new Date('2026-01-10T11:00:00.000Z'),
        leaseDurationMs: 300_000,
      });
      expect(retryRun).toHaveBeenCalledWith({
        syncRunId: expect.any(String),
        leaseOwner: 'worker-a',
        errorMessage: 'UNEXPECTED_ERROR',
        now: new Date('2026-01-10T11:00:00.000Z'),
      });
      expect(outcome).toMatchObject({
        status: 'RETRY_RELEASED',
        processName: definition.processName,
      });
    });

  it('uses canonical lock and retry operations during advancement',
    async () => {
      const database = initializeDatabase(':memory:');
      databases.push(database);
      const lockSchedule = vi.spyOn(database.sync, 'lockSyncSchedule');
      const claimSchedule = vi.spyOn(database.sync, 'claimSyncSchedule');
      const retryRun = vi.spyOn(database.sync, 'retrySyncRun');
      const definition = createAdvancementDefinition(
        'canonical-advancement-delegation',
      );
      const service = new SyncScheduleService(database);
      const now = new Date('2026-01-10T10:30:00.000Z');
      service.register(definition, now);

      const outcome = await service.advance(definition, {
        owner: 'worker-a',
        now: new Date('2026-01-10T11:00:00.000Z'),
        processClaim: async () => {
          throw new Error('SOURCE_UNAVAILABLE');
        },
      });

      expect(lockSchedule).toHaveBeenCalledWith(definition.processName);
      expect(claimSchedule).toHaveBeenCalledWith({
        processName: definition.processName,
        leaseOwner: 'worker-a',
        now: new Date('2026-01-10T11:00:00.000Z'),
        leaseDurationMs: 300_000,
      });
      expect(retryRun).toHaveBeenCalledWith({
        syncRunId: expect.any(String),
        leaseOwner: 'worker-a',
        errorMessage: 'UNEXPECTED_ERROR',
        now: new Date('2026-01-10T11:00:00.000Z'),
      });
      expect(outcome).toMatchObject({
        status: 'RETRY_RELEASED',
        processName: definition.processName,
      });
    });

  it('preserves the legacy registration override during advancement',
    async () => {
      const database = initializeDatabase(':memory:');
      databases.push(database);
      const definition = createAdvancementDefinition(
        'legacy-advancement-registration',
      );
      const register = vi.fn<SyncScheduleRegistrar>(
        (input, now) =>
          database.sync.registerSyncSchedule({ ...input, now }),
      );
      const now = new Date('2026-01-10T10:30:00.000Z');

      await expect(
        new LegacySyncSchedulePersistence(database).advance(
          definition,
          {
            owner: 'worker-a',
            now,
            processClaim: vi.fn(),
          },
          register,
        ),
      ).resolves.toEqual({
        status: 'IDLE',
        processName: definition.processName,
      });
      expect(register).toHaveBeenCalledWith(definition, now);
    });

  it('recomputes a remote schedule occurrence on recurrence revision',
    async () => {
      const schedule = {
        process_name: 'remote-recurrence',
        source_system: 'source',
        event_type: 'sync',
        bootstrap_policy: 'none' as const,
        recurrence: '{"type":"daily","localTime":"01:00"}',
        time_zone: 'UTC',
        enabled: 1,
        next_due_at: new Date('2026-01-11T01:00:00.000Z'),
        last_occurrence_at: null,
        active_run_id: null,
        revision: 0,
      };
      const database: AsyncEntityPersistenceDatabase = {
        execute: async (sql, parameters = []) => {
          if (sql.includes('SELECT * FROM sync_schedules')) {
            return { rows: [{ ...schedule }], affectedRows: 0 };
          }
          if (sql.includes('SELECT status FROM sync_bootstrap_runs')) {
            return { rows: [], affectedRows: 0 };
          }
          if (sql.includes('SELECT bootstrap_policy FROM sync_schedules')) {
            return {
              rows: [{ bootstrap_policy: schedule.bootstrap_policy }],
              affectedRows: 0,
            };
          }
          if (sql.includes('SELECT 1 AS present FROM sync_bootstrap_runs')) {
            return { rows: [], affectedRows: 0 };
          }
          if (sql.startsWith('\n        UPDATE sync_schedules')) {
            schedule.recurrence = String(parameters[0]);
            schedule.time_zone = String(parameters[1]);
            schedule.next_due_at = new Date(String(parameters[2]));
            schedule.revision += 1;
            return { rows: [], affectedRows: 1 };
          }
          return { rows: [], affectedRows: 1 };
        },
      };
      const persistence = createRemoteSyncPersistence(
        withTestTransaction(database),
      );
      const before = await persistence.inspectSyncSchedule({
        processName: 'remote-recurrence',
      });
      expect(before).not.toHaveProperty('lastOccurrenceAt');
      expect(before).not.toHaveProperty('activeRunId');

      const after = await persistence.updateSyncScheduleRecurrence({
        processName: 'remote-recurrence',
        expectedRevision: before.revision,
        recurrence: { type: 'hourly', minute: 30 },
        timeZone: 'UTC',
        now: new Date('2026-01-10T10:05:00.000Z'),
      });

      expect(after).toMatchObject({
        nextDueAt: '2026-01-10T10:30:00.000Z',
      });
      expect(after.revision).not.toBe(before.revision);
    });

  it('preserves a remote schedule revision when enablement is unchanged',
    async () => {
      const schedule = {
        process_name: 'remote-enable',
        source_system: 'source',
        event_type: 'sync',
        bootstrap_policy: 'none' as const,
        recurrence: '{"type":"hourly","minute":0}',
        time_zone: 'UTC',
        enabled: 1,
        next_due_at: new Date('2026-01-10T09:00:00.000Z'),
        last_occurrence_at: null,
        active_run_id: null,
        bootstrap_was_enabled: null,
        revision: 2,
      };
      const database: AsyncEntityPersistenceDatabase = {
        execute: async (sql, parameters = []) => {
          if (sql.includes('SELECT * FROM sync_schedules')) {
            return { rows: [{ ...schedule }], affectedRows: 0 };
          }
          if (sql.includes('SELECT status FROM sync_bootstrap_runs')) {
            return { rows: [], affectedRows: 0 };
          }
          if (sql.includes('SELECT bootstrap_policy FROM sync_schedules')) {
            return {
              rows: [{ bootstrap_policy: schedule.bootstrap_policy }],
              affectedRows: 0,
            };
          }
          if (sql.includes('SELECT 1 AS present FROM sync_bootstrap_runs')) {
            return { rows: [], affectedRows: 0 };
          }
          if (sql.includes('UPDATE sync_schedules')) {
            if (sql.includes('next_due_at =')) {
              schedule.next_due_at = new Date(String(parameters[0]));
            } else if (sql.includes('revision = revision +')) {
              schedule.revision += Number(parameters[2]);
            }
            return { rows: [], affectedRows: 1 };
          }
          return { rows: [], affectedRows: 1 };
        },
      };
      const persistence = createRemoteSyncPersistence(
        withTestTransaction(database),
      );
      const before = await persistence.inspectSyncSchedule({
        processName: 'remote-enable',
      });

      const enabled = await persistence.enableSyncSchedule({
        processName: 'remote-enable',
        now: new Date('2026-01-10T10:30:00.000Z'),
      });

      expect(enabled).toMatchObject({
        revision: before.revision,
        nextDueAt: '2026-01-10T11:00:00.000Z',
      });
    });

  it.each(liveAppDatabaseCases())(
    'keeps a future schedule idle with $driver-native timestamps',
    async (testCase) => {
      const processName = `native-dates-${crypto.randomUUID()}`;
      const persistence = await openTestAppPersistence(testCase);
      try {
        await persistence.execute(`
          INSERT INTO sync_schedules (
            process_name, source_system, event_type, bootstrap_policy,
            recurrence, time_zone, enabled, next_due_at
          ) VALUES (
            ?, 'source', 'sync', 'none',
            '{"type":"hourly","minute":0}', 'UTC', 1, ?
          )
        `, [processName, '2026-01-10T02:00:00.000Z']);

        await expect(new AsyncSyncScheduleService(persistence).advance({
          processName,
          sourceSystem: 'source',
          eventType: 'sync',
          bootstrapPolicy: 'none',
          recurrence: { type: 'hourly', minute: 0 },
          timeZone: 'UTC',
        }, {
          owner: 'worker',
          now: new Date('2026-01-10T01:30:00.000Z'),
          processClaim: vi.fn(),
        })).resolves.toEqual({
          status: 'IDLE',
          processName,
        });
      } finally {
        await persistence.close();
      }
    },
  );

  it('rejects unsupported Bootstrap Policies', () => {
    expect(() => syncScheduleDefinitionSchema.parse({
      processName: 'policy-validation',
      sourceSystem: 'source',
      bootstrapPolicy: 'eventually',
      recurrence: { type: 'hourly', minute: 0 },
      timeZone: 'UTC',
    })).toThrow();
  });

  it('blocks a required-once schedule before bootstrap succeeds', async () => {
    const service = createService();
    const processClaim = vi.fn();
    const definition = {
      processName: 'generic-bootstrap-process',
      sourceSystem: 'source',
      bootstrapPolicy: 'required-once' as const,
      recurrence: { type: 'daily' as const, localTime: '01:00' },
      timeZone: 'UTC',
    };

    const schedule = service.register(
      definition,
      new Date('2026-01-10T00:00:00.000Z'),
    );

    expect(schedule).toMatchObject({
      bootstrapPolicy: 'required-once',
      enabled: false,
    });
    await expect(service.advance(definition, {
      owner: 'worker',
      now: new Date('2026-01-10T02:00:00.000Z'),
      processClaim,
    })).resolves.toEqual({
      status: 'BOOTSTRAP_GATED',
      processName: definition.processName,
    });
    expect(processClaim).not.toHaveBeenCalled();
  });

  it('creates one durable waiting Bootstrap run for required-once schedules', () => {
    const database = initializeDatabase(':memory:');
    databases.push(database);
    const service = new SyncScheduleService(database);
    const definition = {
      processName: 'awaiting-bootstrap',
      sourceSystem: 'source',
      bootstrapPolicy: 'required-once' as const,
      recurrence: { type: 'daily' as const, localTime: '01:00' },
      timeZone: 'UTC',
    };

    service.register(
      definition,
      new Date('2026-01-10T00:00:00.000Z'),
    );
    const first = database.sync.getLatestBootstrapRun(definition.processName);
    service.register(
      definition,
      new Date('2026-01-10T00:30:00.000Z'),
    );
    const second = database.sync.getLatestBootstrapRun(definition.processName);

    expect(first).toMatchObject({
      status: 'AWAITING_START',
    });
    expect(second).toEqual(first);
    expect(database.prepare(`
      SELECT COUNT(*) AS count
      FROM sync_bootstrap_runs
      WHERE process_name = ?
    `).get(definition.processName)).toEqual({ count: 1 });
  });

  it('keeps enable and run-now from bypassing operator admission', () => {
    const database = initializeDatabase(':memory:');
    databases.push(database);
    const service = new SyncScheduleService(database);
    const definition = {
      processName: 'operator-controls-awaiting',
      sourceSystem: 'source',
      bootstrapPolicy: 'required-once' as const,
      recurrence: { type: 'hourly' as const, minute: 0 },
      timeZone: 'UTC',
    };
    service.register(
      definition,
      new Date('2026-01-10T10:00:00.000Z'),
    );

    const enabled = database.sync.enableSyncSchedule({
      processName: definition.processName,
      now: new Date('2026-01-10T10:30:00.000Z'),
    });
    const manual = database.sync.requestManualSyncRun({
      processName: definition.processName,
      requestedAt: new Date('2026-01-10T10:30:00.000Z'),
    });

    expect(enabled.enabled).toBe(false);
    expect(manual).toMatchObject({
      accepted: false,
      reason: 'BOOTSTRAP_REQUIRED',
    });
    expect(database.sync.inspectBootstrap({
      processName: definition.processName,
    }).phase).toBe('AWAITING_START');
  });

  it('gates an active normal run after required-once is adopted', async () => {
    const database = initializeDatabase(':memory:');
    databases.push(database);
    const service = new SyncScheduleService(database);
    const definition = {
      processName: 'policy-change-active-run',
      sourceSystem: 'source',
      bootstrapPolicy: 'none' as const,
      recurrence: { type: 'hourly' as const, minute: 0 },
      timeZone: 'UTC',
    };
    service.register(
      definition,
      new Date('2026-01-10T10:00:00.000Z'),
    );
    const active = database.sync.requestManualSyncRun({
      processName: definition.processName,
      requestedAt: new Date('2026-01-10T10:30:00.000Z'),
    });
    if (!active.accepted) {
      throw new Error('Expected the normal manual run to exist');
    }
    service.register(
      { ...definition, bootstrapPolicy: 'required-once' },
      new Date('2026-01-10T10:45:00.000Z'),
    );
    const processClaim = vi.fn();

    await expect(service.advance(
      { ...definition, bootstrapPolicy: 'required-once' },
      {
        owner: 'worker',
        now: new Date('2026-01-10T11:00:00.000Z'),
        processClaim,
      },
    )).resolves.toEqual({
      status: 'BOOTSTRAP_GATED',
      processName: definition.processName,
    });
    expect(processClaim).not.toHaveBeenCalled();
    expect(database.sync.inspectSyncSchedule({
      processName: definition.processName,
    }).activeRunId).toBe(active.runId);
  });

  it('starts Bootstrap for a disabled schedule without enabling it',
    async () => {
    const database = initializeDatabase(':memory:');
    databases.push(database);
    const service = new SyncScheduleService(database);
    const definition = {
      processName: 'disabled-waiting-bootstrap',
      sourceSystem: 'source',
      bootstrapPolicy: 'required-once' as const,
      recurrence: { type: 'hourly' as const, minute: 0 },
      timeZone: 'UTC',
      enabled: false,
    };
    service.register(
      definition,
      new Date('2026-01-10T10:00:00.000Z'),
    );
    const waiting = database.sync.inspectBootstrap({
      processName: definition.processName,
    });

    const outcome = await new SyncBootstrapOperatorService(
      createLocalSyncBootstrapOperatorPersistenceGateway(database.sync),
    ).execute({
      kind: 'START',
      processName: definition.processName,
      bootstrapRunId: waiting.bootstrapRunId,
      expectedRevision: waiting.revision,
    });

    expect(outcome).toMatchObject({ ok: true });
    expect(database.sync.inspectBootstrap({
      processName: definition.processName,
    })).toMatchObject({
      phase: 'BOOTSTRAPPING',
      schedule: {
        enabled: false,
        wasEnabledBeforeBootstrap: false,
      },
    });
  });

  it('releases policy none without rewriting a waiting Bootstrap run', async () => {
    const database = initializeDatabase(':memory:');
    databases.push(database);
    const service = new SyncScheduleService(database);
    const definition = {
      processName: 'released-waiting-bootstrap',
      sourceSystem: 'source',
      bootstrapPolicy: 'required-once' as const,
      recurrence: { type: 'hourly' as const, minute: 0 },
      timeZone: 'UTC',
    };
    service.register(
      definition,
      new Date('2026-01-10T10:00:00.000Z'),
    );
    const waiting = database.sync.getLatestBootstrapRun(
      definition.processName,
    );
    const processClaim = vi.fn();

    service.register(
      { ...definition, bootstrapPolicy: 'none' },
      new Date('2026-01-10T10:30:00.000Z'),
    );

    expect(database.sync.getLatestBootstrapRun(definition.processName))
      .toEqual(waiting);
    await expect(service.advance(
      { ...definition, bootstrapPolicy: 'none' },
      {
        owner: 'worker',
        now: new Date('2026-01-10T11:01:00.000Z'),
        processClaim,
      },
    )).resolves.toMatchObject({
      status: 'RETRY_RELEASED',
    });
    expect(processClaim).toHaveBeenCalledOnce();
  });

  it('retains one waiting Bootstrap run across an Engine restart', () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'bridgekit-schedule-'));
    directories.push(directory);
    const databasePath = path.join(directory, 'app.db');
    const definition = {
      processName: 'restarted-awaiting-bootstrap',
      sourceSystem: 'source',
      bootstrapPolicy: 'required-once' as const,
      recurrence: { type: 'hourly' as const, minute: 15 },
      timeZone: 'UTC',
    };
    const first = initializeDatabase(databasePath);
    databases.push(first);
    new SyncScheduleService(first).register(
      definition,
      new Date('2026-01-10T10:00:00.000Z'),
    );
    const waiting = first.sync.getLatestBootstrapRun(definition.processName);
    first.close();

    const second = initializeDatabase(databasePath);
    databases.push(second);
    new SyncScheduleService(second).register(
      definition,
      new Date('2026-01-10T10:30:00.000Z'),
    );

    expect(second.sync.getLatestBootstrapRun(definition.processName))
      .toEqual(waiting);
    expect(second.prepare(`
      SELECT COUNT(*) AS count
      FROM sync_bootstrap_runs
      WHERE process_name = ?
    `).get(definition.processName)).toEqual({ count: 1 });
  });

  it.each([
    'BOOTSTRAPPING',
    'AWAITING_REVIEW',
    'AWAITING_ACTIVATION',
    'SUCCESS',
    'FAILED',
  ] as const)(
    'preserves existing %s Bootstrap history during registration',
    (status) => {
      const database = initializeDatabase(':memory:');
      databases.push(database);
      const processName = `existing-${status.toLowerCase()}`;
      recordBootstrapRun(database, processName, status, 'existing-run');
      const definition = {
        processName,
        sourceSystem: 'source',
        bootstrapPolicy: 'required-once' as const,
        recurrence: { type: 'hourly' as const, minute: 0 },
        timeZone: 'UTC',
      };

      new SyncScheduleService(database).register(
        definition,
        new Date('2026-01-10T00:00:00.000Z'),
      );

      expect(database.sync.getLatestBootstrapRun(processName)).toEqual({
        id: 'existing-run',
        syncRunId: 'sync-existing-run',
        status,
      });
      expect(database.prepare(`
        SELECT COUNT(*) AS count
        FROM sync_bootstrap_runs
        WHERE process_name = ?
      `).get(processName)).toEqual({ count: 1 });
    },
  );

  it('creates a waiting run when policy later changes from none to required-once', () => {
    const database = initializeDatabase(':memory:');
    databases.push(database);
    const service = new SyncScheduleService(database);
    const definition = {
      processName: 'late-required-once',
      sourceSystem: 'source',
      bootstrapPolicy: 'none' as const,
      recurrence: { type: 'hourly' as const, minute: 15 },
      timeZone: 'UTC',
    };
    service.register(
      definition,
      new Date('2026-01-10T10:00:00.000Z'),
    );

    expect(database.sync.getLatestBootstrapRun(definition.processName))
      .toBeUndefined();

    service.register(
      { ...definition, bootstrapPolicy: 'required-once' },
      new Date('2026-01-10T10:30:00.000Z'),
    );

    expect(database.sync.getLatestBootstrapRun(definition.processName))
      .toMatchObject({ status: 'AWAITING_START' });
  });

  it('unblocks a required-once schedule after prior bootstrap success', async () => {
    const database = initializeDatabase(':memory:');
    databases.push(database);
    const service = new SyncScheduleService(database);
    const definition = {
      processName: 'successful-bootstrap',
      sourceSystem: 'source',
      bootstrapPolicy: 'required-once' as const,
      recurrence: { type: 'daily' as const, localTime: '01:00' },
      timeZone: 'UTC',
    };
    service.register(definition, new Date('2026-01-10T00:00:00.000Z'));
    recordBootstrapRun(database, definition.processName, 'FAILED', 'failed');
    recordBootstrapRun(database, definition.processName, 'SUCCESS', 'success');

    const restarted = new SyncScheduleService(database).register(
      definition,
      new Date('2026-01-10T00:30:00.000Z'),
    );

    expect(restarted.enabled).toBe(true);
    await expect(new SyncScheduleService(database).advance(definition, {
      owner: 'worker',
      now: new Date('2026-01-10T02:00:00.000Z'),
      processClaim: vi.fn().mockRejectedValue(new Error('stop after claim')),
    })).resolves.toMatchObject({
      status: 'RETRY_RELEASED',
      processName: definition.processName,
    });
  });

  it('continues blocking when required-once history has only failures', async () => {
    const database = initializeDatabase(':memory:');
    databases.push(database);
    const service = new SyncScheduleService(database);
    const definition = {
      processName: 'failed-bootstrap',
      sourceSystem: 'source',
      bootstrapPolicy: 'required-once' as const,
      recurrence: { type: 'hourly' as const, minute: 0 },
      timeZone: 'UTC',
    };
    service.register(definition, new Date('2026-01-10T00:00:00.000Z'));
    recordBootstrapRun(database, definition.processName, 'FAILED', 'failure');

    const restarted = new SyncScheduleService(database).register(
      definition,
      new Date('2026-01-10T00:30:00.000Z'),
    );

    expect(restarted.enabled).toBe(false);
    await expect(new SyncScheduleService(database).advance(definition, {
      owner: 'worker',
      now: new Date('2026-01-10T02:00:00.000Z'),
      processClaim: vi.fn(),
    })).resolves.toEqual({
      status: 'BOOTSTRAP_GATED',
      processName: definition.processName,
    });
  });

  it('restores saved enablement when required-once is removed', () => {
    const service = createService();
    const required = service.register({
      processName: 'policy-removal',
      sourceSystem: 'source',
      bootstrapPolicy: 'required-once',
      recurrence: { type: 'hourly', minute: 15 },
      timeZone: 'UTC',
    }, new Date('2026-01-10T10:00:00.000Z'));

    const reconciled = service.register({
      processName: 'policy-removal',
      sourceSystem: 'source',
      bootstrapPolicy: 'none',
      recurrence: { type: 'hourly', minute: 15 },
      timeZone: 'UTC',
    }, new Date('2026-01-11T10:00:00.000Z'));

    expect(required.enabled).toBe(false);
    expect(reconciled).toMatchObject({
      bootstrapPolicy: 'none',
      enabled: true,
      nextDueAt: required.nextDueAt,
    });
  });

  it('preserves an operator disable through bootstrap success', () => {
    const database = initializeDatabase(':memory:');
    databases.push(database);
    const service = new SyncScheduleService(database);
    const definition = {
      processName: 'operator-disabled-bootstrap',
      sourceSystem: 'source',
      bootstrapPolicy: 'required-once' as const,
      recurrence: { type: 'hourly' as const, minute: 0 },
      timeZone: 'UTC',
    };
    service.register(definition, new Date('2026-01-10T10:00:00.000Z'));
    database.sync.disableSyncSchedule({
      processName: definition.processName,
    });
    recordBootstrapRun(
      database,
      definition.processName,
      'SUCCESS',
      'operator-success',
    );

    const reconciled = service.register(
      definition,
      new Date('2026-01-10T11:00:00.000Z'),
    );
    const policyRemoved = service.register({
      ...definition,
      bootstrapPolicy: 'none',
    }, new Date('2026-01-10T12:00:00.000Z'));

    expect(reconciled.enabled).toBe(false);
    expect(policyRemoved.enabled).toBe(false);
  });

  it('adopts policy for an existing schedule after reopening the database', () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'bridgekit-schedule-'));
    directories.push(directory);
    const databasePath = path.join(directory, 'app.db');
    const definition = {
      processName: 'restart-policy',
      sourceSystem: 'source',
      bootstrapPolicy: 'required-once' as const,
      recurrence: { type: 'hourly' as const, minute: 0 },
      timeZone: 'UTC',
    };
    const first = initializeDatabase(databasePath);
    databases.push(first);
    const initial = new SyncScheduleService(first).register(
      {
        ...definition,
        bootstrapPolicy: 'none',
      },
      new Date('2026-01-10T10:00:00.000Z'),
    );
    first.close();

    const second = initializeDatabase(databasePath);
    databases.push(second);
    const restarted = new SyncScheduleService(second).register(
      definition,
      new Date('2026-01-10T10:30:00.000Z'),
    );

    expect(restarted).toMatchObject({
      bootstrapPolicy: 'required-once',
      enabled: false,
      nextDueAt: initial.nextDueAt,
    });
    expect(restarted.revision).not.toBe(initial.revision);
  });

  it('preserves persisted intent when a definition is re-registered', async () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'bridgekit-schedule-'));
    directories.push(directory);
    const databasePath = path.join(directory, 'app.db');
    const definition = {
      processName: 'authoritative-schedule',
      sourceSystem: 'source',
      recurrence: { type: 'hourly' as const, minute: 15 },
      timeZone: 'UTC',
      enabled: true,
    };
    const first = initializeDatabase(databasePath);
    new SyncScheduleService(first).register(
      definition,
      new Date('2026-01-01T00:00:00.000Z'),
    );
    first.close();
    const persistence = await openSyncPersistence({
      driver: 'sqlite',
      connection: databasePath,
    });
    const updated = persistence.updateSyncScheduleRecurrence({
      processName: definition.processName,
      recurrence: { type: 'daily', localTime: '09:30' },
      timeZone: 'America/New_York',
      expectedRevision: persistence.inspectSyncSchedule({
        processName: definition.processName,
      }).revision,
      now: new Date('2026-01-01T12:00:00.000Z'),
    });
    const disabled = persistence.disableSyncSchedule({
      processName: definition.processName,
    });
    await persistence.close();

    const second = initializeDatabase(databasePath);
    databases.push(second);
    const restarted = new SyncScheduleService(second).register(
      definition,
      new Date('2026-01-02T12:00:00.000Z'),
    );

    expect(restarted).toMatchObject({
      recurrence: { type: 'daily', localTime: '09:30' },
      timeZone: 'America/New_York',
      enabled: false,
      nextDueAt: updated.nextDueAt,
      revision: disabled.revision,
    });
    expect(disabled.revision).not.toBe(updated.revision);
  });

  it('blocks manual runs for every active Sync Bootstrap state', () => {
    const database = initializeDatabase(':memory:');
    databases.push(database);
    const service = new SyncScheduleService(database);
    service.register({
      processName: 'bootstrap-gate',
      sourceSystem: 'source',
      recurrence: { type: 'daily', localTime: '01:00' },
      timeZone: 'UTC',
    }, new Date('2026-01-10T00:00:00.000Z'));
    const insert = database.prepare(`
      INSERT INTO sync_bootstrap_runs (
        id, process_name, source_system_id, target_system_id,
        entity_id, sync_run_id, status
      ) VALUES (?, 'bootstrap-gate', 'system-source', 'system-target',
        'entity-record', ?, ?)
    `);

    for (const status of [
      'BOOTSTRAPPING',
      'AWAITING_REVIEW',
      'AWAITING_ACTIVATION',
    ] as const) {
      database.prepare(
        'DELETE FROM sync_bootstrap_runs WHERE process_name = ?',
      ).run('bootstrap-gate');
      insert.run(`bootstrap-${status}`, `sync-${status}`, status);

      expect(database.sync.requestManualSyncRun({
        processName: 'bootstrap-gate',
        requestedAt: new Date('2026-01-10T00:30:00.000Z'),
      })).toEqual({
        accepted: false,
        status: 'REJECTED',
        processName: 'bootstrap-gate',
        reason: 'BOOTSTRAP_REQUIRED',
      });
    }
  });

  it('registers missing schedule state with a future wall-clock occurrence', () => {
    const service = createService();

    const schedule = service.register({
      processName: 'source-records-target',
      sourceSystem: 'source',
      recurrence: {
        type: 'daily',
        localTime: '01:00',
      },
      timeZone: 'UTC',
    }, new Date('2026-01-10T00:30:00.000Z'));

    expect(schedule).toMatchObject({
      processName: 'source-records-target',
      bootstrapPolicy: 'none',
      enabled: true,
      nextDueAt: '2026-01-10T01:00:00.000Z',
    });
  });

  it('uses the next valid instant for a nonexistent daylight-saving time', () => {
    const service = createService();

    const schedule = service.register({
      processName: 'spring-forward',
      sourceSystem: 'source',
      recurrence: {
        type: 'daily',
        localTime: '02:30',
      },
      timeZone: 'America/New_York',
    }, new Date('2026-03-07T12:00:00.000Z'));

    expect(schedule.nextDueAt).toBe('2026-03-08T07:00:00.000Z');
  });

  it('uses only the first instant of a repeated daylight-saving time', () => {
    const service = createService();

    const schedule = service.register({
      processName: 'fall-back',
      sourceSystem: 'source',
      recurrence: {
        type: 'daily',
        localTime: '01:30',
      },
      timeZone: 'America/New_York',
    }, new Date('2026-11-01T00:00:00.000Z'));

    expect(schedule.nextDueAt).toBe('2026-11-01T05:30:00.000Z');
  });

  it('advances a skipped hourly wall time to the first valid instant', () => {
    const service = createService();

    const schedule = service.register({
      processName: 'hourly-spring-forward',
      sourceSystem: 'source',
      recurrence: {
        type: 'hourly',
        minute: 30,
      },
      timeZone: 'America/New_York',
    }, new Date('2026-03-08T06:45:00.000Z'));

    expect(schedule.nextDueAt).toBe('2026-03-08T07:00:00.000Z');
  });

  it('does not repeat an hourly wall-clock occurrence during fall-back', () => {
    const service = createService();

    const schedule = service.register({
      processName: 'hourly-fall-back',
      sourceSystem: 'source',
      recurrence: {
        type: 'hourly',
        minute: 30,
      },
      timeZone: 'America/New_York',
    }, new Date('2026-11-01T05:45:00.000Z'));

    expect(schedule.nextDueAt).toBe('2026-11-01T07:30:00.000Z');
  });

  it('coalesces missed hourly slots into one durable occurrence', async () => {
    const database = initializeDatabase(':memory:');
    databases.push(database);
    const service = new SyncScheduleService(database);
    const definition = {
      processName: 'hourly-records',
      sourceSystem: 'source',
      recurrence: {
        type: 'hourly' as const,
        minute: 15,
      },
      timeZone: 'UTC',
    };
    service.register(
      definition,
      new Date('2026-01-10T10:00:00.000Z'),
    );
    const claims: SyncRunClaim[] = [];
    const processClaim = vi.fn(async (claim: SyncRunClaim) => {
      claims.push(claim);
      throw new Error('release for a retry');
    });

    await expect(service.advance(definition, {
      owner: 'worker-a',
      now: new Date('2026-01-10T13:20:00.000Z'),
      processClaim,
    })).resolves.toMatchObject({
      status: 'RETRY_RELEASED',
      scheduledOccurrenceAt: '2026-01-10T13:15:00.000Z',
      attempts: 1,
    });
    await expect(service.advance(definition, {
      owner: 'worker-b',
      now: new Date('2026-01-10T13:20:00.000Z'),
      processClaim,
    })).resolves.toMatchObject({
      status: 'RETRY_RELEASED',
      scheduledOccurrenceAt: '2026-01-10T13:15:00.000Z',
      attempts: 2,
    });

    expect(claims).toHaveLength(2);
    expect(claims[0]).toMatchObject({
      processName: 'hourly-records',
      scheduledOccurrenceAt: '2026-01-10T13:15:00.000Z',
      phase: 'POLLING',
      attempts: 1,
      leaseOwner: 'worker-a',
    });
    expect(claims[1]).toMatchObject({
      id: claims[0]?.id,
      attempts: 2,
      leaseOwner: 'worker-b',
    });
    expect(database.sync.inspectSyncSchedule({
      processName: 'hourly-records',
    })).toMatchObject({
      lastOccurrenceAt: '2026-01-10T13:15:00.000Z',
      nextDueAt: '2026-01-10T14:15:00.000Z',
      activeRunId: claims[0]?.id,
    });
  });

  it('does not overwrite another owner when processing finishes late', async () => {
    const database = initializeDatabase(':memory:');
    databases.push(database);
    const service = new SyncScheduleService(database);
    const definition = {
      processName: 'cohesive-owner-race',
      sourceSystem: 'source',
      recurrence: { type: 'hourly' as const, minute: 0 },
      timeZone: 'UTC',
    };
    service.register(definition, new Date('2026-01-10T10:30:00.000Z'));

    const outcome = await service.advance(definition, {
      owner: 'worker-a',
      now: new Date('2026-01-10T11:01:00.000Z'),
      processClaim: async (claim) => {
        const processing = await publishProcessingEvidence(
          database,
          claim,
          'late-owner-poll',
        );
        database.prepare(`
          UPDATE sync_runs
          SET lease_owner = 'worker-b',
              lease_expires_at = '2026-01-10T11:10:00.000Z'
          WHERE id = ?
        `).run(claim.id);
        database.prepare(`
          UPDATE sync_schedules
          SET lease_owner = 'worker-b',
              lease_expires_at = '2026-01-10T11:10:00.000Z'
          WHERE active_run_id = ?
        `).run(claim.id);
        return processing;
      },
    });

    if (outcome.status !== 'LEASE_LOST') {
      throw new Error(`Expected lease loss, received ${outcome.status}`);
    }
    expect(database.prepare(`
      SELECT phase, lease_owner, lease_expires_at, error_message
      FROM sync_runs
      WHERE id = ?
    `).get(outcome.runId)).toEqual({
      phase: 'POLLING',
      lease_owner: 'worker-b',
      lease_expires_at: '2026-01-10T11:10:00.000Z',
      error_message: null,
    });
    expect(database.prepare(`
      SELECT COUNT(*) AS count
      FROM reconciliation_runs
    `).get()).toEqual({ count: 0 });
  });

  it('fences handoff after lease expiry without replacement ownership', async () => {
    const database = initializeDatabase(':memory:');
    databases.push(database);
    const service = new SyncScheduleService(database);
    const definition = {
      processName: 'cohesive-expiry',
      sourceSystem: 'source',
      recurrence: { type: 'hourly' as const, minute: 0 },
      timeZone: 'UTC',
    };
    service.register(definition, new Date('2026-01-10T10:30:00.000Z'));
    let currentTime = new Date('2026-01-10T11:01:00.000Z');

    const outcome = await service.advance(definition, {
      owner: 'worker-a',
      clock: () => new Date(currentTime),
      leaseDurationMs: 1_000,
      processClaim: async (claim) => {
        const processing = await publishProcessingEvidence(
          database,
          claim,
          'expired-handoff-poll',
        );
        currentTime = new Date('2026-01-10T11:01:02.000Z');
        return processing;
      },
    });

    expect(outcome.status).toBe('LEASE_LOST');
    expect(database.prepare(`
      SELECT phase, lease_owner, error_message
      FROM sync_runs
    `).get()).toEqual({
      phase: 'POLLING',
      lease_owner: 'worker-a',
      error_message: null,
    });
    expect(database.prepare(`
      SELECT COUNT(*) AS count
      FROM reconciliation_runs
    `).get()).toEqual({ count: 0 });
  });

  it('aborts processing when heartbeat renewal loses the lease', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-01-10T11:01:00.000Z'));
      const database = initializeDatabase(':memory:');
      databases.push(database);
      const service = new SyncScheduleService(database);
      const definition = {
        processName: 'cohesive-heartbeat',
        sourceSystem: 'source',
        recurrence: { type: 'hourly' as const, minute: 0 },
        timeZone: 'UTC',
      };
      service.register(definition, new Date('2026-01-10T10:30:00.000Z'));
      let signalWasAborted = false;

      const running = service.advance(definition, {
        owner: 'worker-a',
        clock: () => new Date(),
        leaseDurationMs: 1_000,
        processClaim: async (_claim, signal) => {
          await new Promise<void>((resolve) => {
            signal.addEventListener('abort', () => {
              signalWasAborted = true;
              resolve();
            }, { once: true });
          });
          return undefined;
        },
      });
      await vi.advanceTimersByTimeAsync(0);
      const claim = database.prepare(`
        SELECT id
        FROM sync_runs
      `).get<{ id: string }>();
      if (claim === undefined) {
        throw new Error('Expected the heartbeat test to claim a run');
      }
      database.prepare(`
        UPDATE sync_runs
        SET lease_owner = 'worker-b',
            lease_expires_at = '2026-01-10T11:10:00.000Z'
        WHERE id = ?
      `).run(claim.id);
      database.prepare(`
        UPDATE sync_schedules
        SET lease_owner = 'worker-b',
            lease_expires_at = '2026-01-10T11:10:00.000Z'
        WHERE active_run_id = ?
      `).run(claim.id);

      await vi.advanceTimersByTimeAsync(400);
      await expect(running).resolves.toEqual({
        status: 'LEASE_LOST',
        processName: definition.processName,
        runId: claim.id,
      });
      expect(signalWasAborted).toBe(true);
      expect(database.prepare(`
        SELECT phase, lease_owner
        FROM sync_runs
        WHERE id = ?
      `).get(claim.id)).toEqual({
        phase: 'POLLING',
        lease_owner: 'worker-b',
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('renews the lease while contribution processing remains active', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-01-10T11:01:00.000Z'));
      const database = initializeDatabase(':memory:');
      databases.push(database);
      const service = new SyncScheduleService(database);
      const definition = {
        processName: 'cohesive-heartbeat-renewal',
        sourceSystem: 'source',
        recurrence: { type: 'hourly' as const, minute: 0 },
        timeZone: 'UTC',
      };
      service.register(definition, new Date('2026-01-10T10:30:00.000Z'));
      let finish!: () => void;
      const processing = new Promise<void>((resolve) => {
        finish = resolve;
      });

      const running = service.advance(definition, {
        owner: 'worker-a',
        clock: () => new Date(),
        leaseDurationMs: 1_000,
        processClaim: async (claim) => {
          await processing;
          return await publishProcessingEvidence(
            database,
            claim,
            'heartbeat-renewal-poll',
          );
        },
      });
      await vi.advanceTimersByTimeAsync(1_200);
      const competing = service.advance(definition, {
        owner: 'worker-b',
        now: new Date(),
        leaseDurationMs: 1_000,
        processClaim: vi.fn(),
      });
      finish();

      await expect(competing).resolves.toEqual({
        status: 'IDLE',
        processName: definition.processName,
      });
      await expect(running).resolves.toMatchObject({
        status: 'ACTIONS_READY',
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('reclaims an expired lease through cohesive advancement', async () => {
    const database = initializeDatabase(':memory:');
    databases.push(database);
    const service = new SyncScheduleService(database);
    const definition = {
      processName: 'lease-recovery',
      sourceSystem: 'source',
      recurrence: {
        type: 'hourly' as const,
        minute: 0,
      },
      timeZone: 'UTC',
    };
    service.register(
      definition,
      new Date('2026-01-10T10:30:00.000Z'),
    );
    let now = new Date('2026-01-10T11:01:00.000Z');
    let abandoned: SyncRunClaim | undefined;

    await expect(service.advance(definition, {
      owner: 'worker-a',
      clock: () => now,
      leaseDurationMs: 1_000,
      processClaim: async (claim) => {
        abandoned = claim;
        database.prepare(`
          UPDATE sync_runs
          SET lease_expires_at = '2026-01-10T11:01:00.000Z'
          WHERE id = ?
        `).run(claim.id);
        throw new Error('lease expired while processing');
      },
    })).resolves.toMatchObject({
      status: 'LEASE_LOST',
    });
    now = new Date('2026-01-10T11:02:00.000Z');
    let resumed: SyncRunClaim | undefined;

    await expect(service.advance(definition, {
      owner: 'worker-b',
      clock: () => now,
      processClaim: async (claim) => {
        resumed = claim;
        throw new Error('stop after reclaim');
      },
    })).resolves.toMatchObject({
      status: 'RETRY_RELEASED',
    });

    expect(resumed).toMatchObject({
      id: abandoned?.id,
      scheduledOccurrenceAt: abandoned?.scheduledOccurrenceAt,
      triggerId: abandoned?.triggerId,
      attempts: 2,
      leaseOwner: 'worker-b',
    });
  });

  it('keeps one active occurrence across schedule persistence commands', () => {
    const database = initializeDatabase(':memory:');
    databases.push(database);
    const service = new SyncScheduleService(database);
    service.register({
      processName: 'operator-controls',
      sourceSystem: 'source',
      recurrence: {
        type: 'daily',
        localTime: '01:00',
      },
      timeZone: 'UTC',
    }, new Date('2026-01-10T00:00:00.000Z'));

    const manual = database.sync.requestManualSyncRun({
      processName: 'operator-controls',
      requestedAt: new Date('2026-01-10T00:30:00.000Z'),
    });
    database.sync.disableSyncSchedule({
      processName: 'operator-controls',
    });
    const repeatedManual = database.sync.requestManualSyncRun({
      processName: 'operator-controls',
      requestedAt: new Date('2026-01-10T02:00:00.000Z'),
    });
    if (!manual.accepted) {
      throw new Error('Expected the operator to retain its manual claim');
    }

    expect(repeatedManual).toEqual({
      accepted: false,
      status: 'REJECTED',
      processName: 'operator-controls',
      reason: 'SCHEDULE_DISABLED',
    });
    expect(database.sync.inspectSyncSchedule({
      processName: 'operator-controls',
    })).toMatchObject({
      enabled: false,
      activeRunId: manual.runId,
    });

    database.sync.enableSyncSchedule({
      processName: 'operator-controls',
      now: new Date('2026-01-11T00:00:00.000Z'),
    });
    expect(database.sync.inspectSyncSchedule({
      processName: 'operator-controls',
    })).toMatchObject({
      enabled: true,
      activeRunId: manual.runId,
    });
  });

  it('durably requests a manual run for a normal worker to claim', async () => {
    const database = initializeDatabase(':memory:');
    databases.push(database);
    const service = new SyncScheduleService(database);
    service.register({
      processName: 'manual-request',
      sourceSystem: 'source',
      recurrence: {
        type: 'daily',
        localTime: '01:00',
      },
      timeZone: 'UTC',
    }, new Date('2026-01-10T00:00:00.000Z'));

    const request = database.sync.requestManualSyncRun({
      processName: 'manual-request',
      requestedAt: new Date('2026-01-10T00:30:00.000Z'),
    });

    expect(request).toMatchObject({
      accepted: true,
      status: 'ACCEPTED',
      processName: 'manual-request',
      scheduledOccurrenceAt: '2026-01-10T00:30:00.000Z',
    });
    const run = request.accepted ? request : undefined;
    if (run === undefined) {
      throw new Error('Expected the manual request to be accepted');
    }
    expect(database.prepare(`
      SELECT attempts, lease_owner, lease_expires_at
      FROM sync_runs
      WHERE id = ?
    `).get(run.runId)).toEqual({
      attempts: 0,
      lease_owner: null,
      lease_expires_at: null,
    });

    const definition = {
      processName: 'manual-request',
      sourceSystem: 'source',
      recurrence: { type: 'daily' as const, localTime: '01:00' },
      timeZone: 'UTC',
    };
    await expect(service.advance(definition, {
      owner: 'worker-a',
      now: new Date('2026-01-10T00:31:00.000Z'),
      processClaim: async (claim) => {
        expect(claim).toMatchObject({
          id: run.runId,
          triggerId: run.triggerId,
          attempts: 1,
          leaseOwner: 'worker-a',
        });
        return await publishProcessingEvidence(
          database,
          claim,
          'manual-request-poll',
        );
      },
    })).resolves.toMatchObject({
      status: 'ACTIONS_READY',
      runId: run.runId,
      triggerId: run.triggerId,
      attempts: 1,
    });
  });

  it('rejects a Bootstrap-gated manual request without changing state', () => {
    const database = initializeDatabase(':memory:');
    databases.push(database);
    const service = new SyncScheduleService(database);
    service.register({
      processName: 'manual-bootstrap-gate',
      sourceSystem: 'source',
      bootstrapPolicy: 'required-once',
      recurrence: {
        type: 'daily',
        localTime: '01:00',
      },
      timeZone: 'UTC',
    }, new Date('2026-01-10T00:00:00.000Z'));
    const before = database.sync.inspectSyncSchedule({
      processName: 'manual-bootstrap-gate',
      now: new Date('2026-01-10T00:00:00.000Z'),
    });

    expect(database.sync.requestManualSyncRun({
      processName: 'manual-bootstrap-gate',
      requestedAt: new Date('2026-01-10T00:30:00.000Z'),
    })).toEqual({
      accepted: false,
      status: 'REJECTED',
      processName: 'manual-bootstrap-gate',
      reason: 'BOOTSTRAP_REQUIRED',
    });
    expect(database.sync.inspectSyncSchedule({
      processName: 'manual-bootstrap-gate',
      now: new Date('2026-01-10T00:00:00.000Z'),
    })).toEqual(before);
    expect(database.prepare(`
      SELECT COUNT(*) AS count
      FROM sync_runs
    `).get()).toEqual({ count: 0 });
  });

  it('rejects a disabled schedule manual request without changing state', () => {
    const database = initializeDatabase(':memory:');
    databases.push(database);
    const service = new SyncScheduleService(database);
    service.register({
      processName: 'manual-disabled',
      sourceSystem: 'source',
      recurrence: {
        type: 'daily',
        localTime: '01:00',
      },
      timeZone: 'UTC',
    }, new Date('2026-01-10T00:00:00.000Z'));
    database.sync.disableSyncSchedule({
      processName: 'manual-disabled',
    });
    const before = database.sync.inspectSyncSchedule({
      processName: 'manual-disabled',
      now: new Date('2026-01-10T00:00:00.000Z'),
    });

    expect(database.sync.requestManualSyncRun({
      processName: 'manual-disabled',
    })).toEqual({
      accepted: false,
      status: 'REJECTED',
      processName: 'manual-disabled',
      reason: 'SCHEDULE_DISABLED',
    });
    expect(database.sync.inspectSyncSchedule({
      processName: 'manual-disabled',
      now: new Date('2026-01-10T00:00:00.000Z'),
    })).toEqual(before);
    expect(database.prepare(`
      SELECT COUNT(*) AS count
      FROM sync_runs
    `).get()).toEqual({ count: 0 });
  });

  it('rejects a repeated manual request with the active run identity', () => {
    const database = initializeDatabase(':memory:');
    databases.push(database);
    const service = new SyncScheduleService(database);
    service.register({
      processName: 'manual-conflict',
      sourceSystem: 'source',
      recurrence: {
        type: 'daily',
        localTime: '01:00',
      },
      timeZone: 'UTC',
    }, new Date('2026-01-10T00:00:00.000Z'));
    const accepted = database.sync.requestManualSyncRun({
      processName: 'manual-conflict',
      requestedAt: new Date('2026-01-10T00:30:00.000Z'),
    });
    if (!accepted.accepted) {
      throw new Error('Expected the first manual request to be accepted');
    }

    expect(database.sync.requestManualSyncRun({
      processName: 'manual-conflict',
      requestedAt: new Date('2026-01-10T00:31:00.000Z'),
    })).toEqual({
      accepted: false,
      status: 'REJECTED',
      processName: 'manual-conflict',
      reason: 'ACTIVE_RUN',
      activeRunId: accepted.runId,
    });
  });

  it('rejects a completed occurrence identity without reactivating it', () => {
    const database = initializeDatabase(':memory:');
    databases.push(database);
    const service = new SyncScheduleService(database);
    service.register({
      processName: 'manual-completed-conflict',
      sourceSystem: 'source',
      recurrence: {
        type: 'daily',
        localTime: '01:00',
      },
      timeZone: 'UTC',
    }, new Date('2026-01-10T00:00:00.000Z'));
    const requestedAt = new Date('2026-01-10T00:30:00.000Z');
    const accepted = database.sync.requestManualSyncRun({
      processName: 'manual-completed-conflict',
      requestedAt,
    });
    if (!accepted.accepted) {
      throw new Error('Expected the manual request to be accepted');
    }
    database.prepare(`
      UPDATE sync_runs
      SET completed_at = ?
      WHERE id = ?
    `).run(
      '2026-01-10T00:31:00.000Z',
      accepted.runId,
    );
    database.prepare(`
      UPDATE sync_schedules
      SET active_run_id = NULL,
          lease_owner = NULL,
          lease_expires_at = NULL
      WHERE process_name = ?
    `).run(
      'manual-completed-conflict',
    );

    expect(database.sync.requestManualSyncRun({
      processName: 'manual-completed-conflict',
      requestedAt,
    })).toEqual({
      accepted: false,
      status: 'REJECTED',
      processName: 'manual-completed-conflict',
      reason: 'OCCURRENCE_EXISTS',
      existingRunId: accepted.runId,
    });
    expect(database.prepare(`
      SELECT completed_at
      FROM sync_runs
      WHERE id = ?
    `).get(accepted.runId)).toEqual({
      completed_at: '2026-01-10T00:31:00.000Z',
    });
  });

  it('rejects an unregistered manual request without changing state', () => {
    const database = initializeDatabase(':memory:');
    databases.push(database);

    expect(database.sync.requestManualSyncRun({
      processName: 'manual-unregistered',
    })).toEqual({
      accepted: false,
      status: 'REJECTED',
      processName: 'manual-unregistered',
      reason: 'SCHEDULE_NOT_REGISTERED',
    });
    expect(database.prepare(`
      SELECT COUNT(*) AS count
      FROM sync_runs
    `).get()).toEqual({ count: 0 });
  });

  it('does not transfer an active advancement to another owner', async () => {
    const service = createService();
    const definition = {
      processName: 'manual-owner',
      sourceSystem: 'source',
      recurrence: {
        type: 'daily' as const,
        localTime: '01:00',
      },
      timeZone: 'UTC',
    };
    service.register(
      definition,
      new Date('2026-01-10T00:00:00.000Z'),
    );
    let finish!: () => void;
    let markStarted!: () => void;
    const processing = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const first = service.advance(definition, {
      owner: 'worker-a',
      now: new Date('2026-01-10T01:01:00.000Z'),
      processClaim: async () => {
        markStarted();
        await processing;
        throw new Error('stop after owner check');
      },
    });
    await started;

    await expect(service.advance(definition, {
      owner: 'worker-b',
      now: new Date('2026-01-10T01:02:00.000Z'),
      processClaim: vi.fn(),
    })).resolves.toEqual({
      status: 'IDLE',
      processName: definition.processName,
    });
    finish();
    await expect(first).resolves.toMatchObject({
      status: 'RETRY_RELEASED',
    });
  });
});
