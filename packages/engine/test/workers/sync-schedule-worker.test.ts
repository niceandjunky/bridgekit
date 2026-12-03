// SPDX-License-Identifier: Apache-2.0
import { afterEach, describe, expect, it, vi } from 'vitest';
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
    const processClaim = vi.fn().mockResolvedValue(undefined);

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
    const { service } = createContext();
    service.register(definition, new Date('2026-01-10T10:30:00.000Z'));
    const processClaim = vi.fn()
      .mockRejectedValueOnce(new Error('poll transport unavailable'))
      .mockResolvedValueOnce(undefined);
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
      processClaim: async () => running,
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
      processClaim: async (_claim, signal) =>
        await new Promise<void>((resolve) => {
          signal.addEventListener('abort', () => {
            processAborted = true;
            resolve();
          }, { once: true });
        }),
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
