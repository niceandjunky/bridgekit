// SPDX-License-Identifier: Apache-2.0
import { afterEach, describe, expect, it } from 'vitest';
import { initializeDatabase } from '../../src/persistence/database.js';
import type { DatabaseConnection } from '../../src/persistence/database.js';
import { SyncScheduleService } from '../../src/sync/schedule.js';

const databases: DatabaseConnection[] = [];

afterEach(() => {
  for (const database of databases.splice(0)) {
    if (database.open) {
      database.close();
    }
  }
});

function createService(): SyncScheduleService {
  const database = initializeDatabase(':memory:');
  databases.push(database);
  return new SyncScheduleService(database);
}

describe('SyncScheduleService', () => {
  it('blocks manual runs while Sync Bootstrap is active', () => {
    const database = initializeDatabase(':memory:');
    databases.push(database);
    const service = new SyncScheduleService(database);
    service.register({
      processName: 'bootstrap-gate',
      sourceSystem: 'hr',
      recurrence: { type: 'daily', localTime: '01:00' },
      timeZone: 'UTC',
    }, new Date('2026-01-10T00:00:00.000Z'));
    const insert = database.prepare(`
      INSERT INTO sync_bootstrap_runs (
        id, process_name, source_system_id, target_system_id,
        entity_id, sync_run_id, status
      ) VALUES (?, 'bootstrap-gate', 'system-hr', 'system-learning',
        'entity-employee', ?, ?)
    `);

    for (const status of ['BOOTSTRAPPING', 'AWAITING_REVIEW'] as const) {
      database.prepare(
        'DELETE FROM sync_bootstrap_runs WHERE process_name = ?',
      ).run('bootstrap-gate');
      insert.run(`bootstrap-${status}`, `sync-${status}`, status);

      expect(service.runNow(
        'bootstrap-gate',
        'operator',
        new Date('2026-01-10T00:30:00.000Z'),
      )).toBeUndefined();
    }
  });

  it('registers missing schedule state with a future wall-clock occurrence', () => {
    const service = createService();

    const schedule = service.register({
      processName: 'hr-employees-learning',
      sourceSystem: 'hr',
      recurrence: {
        type: 'daily',
        localTime: '01:00',
      },
      timeZone: 'UTC',
    }, new Date('2026-01-10T00:30:00.000Z'));

    expect(schedule).toMatchObject({
      processName: 'hr-employees-learning',
      enabled: false,
      nextDueAt: '2026-01-10T01:00:00.000Z',
    });
  });

  it('uses the next valid instant for a nonexistent daylight-saving time', () => {
    const service = createService();

    const schedule = service.register({
      processName: 'spring-forward',
      sourceSystem: 'hr',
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
      sourceSystem: 'hr',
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
      sourceSystem: 'hr',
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
      sourceSystem: 'hr',
      recurrence: {
        type: 'hourly',
        minute: 30,
      },
      timeZone: 'America/New_York',
    }, new Date('2026-11-01T05:45:00.000Z'));

    expect(schedule.nextDueAt).toBe('2026-11-01T07:30:00.000Z');
  });

  it('atomically coalesces missed hourly slots and prevents a second owner claiming them', () => {
    const service = createService();
    service.register({
      processName: 'hourly-employees',
      sourceSystem: 'hr',
      recurrence: {
        type: 'hourly',
        minute: 15,
      },
      timeZone: 'UTC',
    }, new Date('2026-01-10T10:00:00.000Z'));

    const first = service.claimDue('hourly-employees', {
      owner: 'worker-a',
      now: new Date('2026-01-10T13:20:00.000Z'),
    });
    const second = service.claimDue('hourly-employees', {
      owner: 'worker-b',
      now: new Date('2026-01-10T13:20:00.000Z'),
    });

    expect(first).toMatchObject({
      processName: 'hourly-employees',
      scheduledOccurrenceAt: '2026-01-10T13:15:00.000Z',
      phase: 'PENDING_POLL',
      attempts: 1,
      leaseOwner: 'worker-a',
    });
    expect(second).toBeUndefined();
    expect(service.getSchedule('hourly-employees')).toMatchObject({
      lastOccurrenceAt: '2026-01-10T13:15:00.000Z',
      nextDueAt: '2026-01-10T14:15:00.000Z',
      activeRunId: first?.id,
    });
  });

  it('reclaims an expired lease on the existing durable occurrence', () => {
    const service = createService();
    service.register({
      processName: 'lease-recovery',
      sourceSystem: 'hr',
      recurrence: {
        type: 'hourly',
        minute: 0,
      },
      timeZone: 'UTC',
    }, new Date('2026-01-10T10:30:00.000Z'));

    const abandoned = service.claimDue('lease-recovery', {
      owner: 'worker-a',
      now: new Date('2026-01-10T11:01:00.000Z'),
      leaseDurationMs: 1_000,
    });
    const resumed = service.claimDue('lease-recovery', {
      owner: 'worker-b',
      now: new Date('2026-01-10T11:02:00.000Z'),
    });

    expect(resumed).toMatchObject({
      id: abandoned?.id,
      scheduledOccurrenceAt: abandoned?.scheduledOccurrenceAt,
      triggerId: abandoned?.triggerId,
      attempts: 2,
      leaseOwner: 'worker-b',
    });
  });

  it('keeps one active occurrence across enable, disable, and run-now', () => {
    const service = createService();
    service.register({
      processName: 'operator-controls',
      sourceSystem: 'hr',
      recurrence: {
        type: 'daily',
        localTime: '01:00',
      },
      timeZone: 'UTC',
    }, new Date('2026-01-10T00:00:00.000Z'));

    const manual = service.runNow(
      'operator-controls',
      'operator',
      new Date('2026-01-10T00:30:00.000Z'),
    );
    service.disable('operator-controls');
    const whileDisabled = service.claimDue('operator-controls', {
      owner: 'worker-b',
      now: new Date('2026-01-10T02:00:00.000Z'),
    });
    const repeatedManual = service.runNow(
      'operator-controls',
      'operator',
      new Date('2026-01-10T02:00:00.000Z'),
    );
    if (manual === undefined || repeatedManual === undefined) {
      throw new Error('Expected the operator to retain its manual claim');
    }

    expect(whileDisabled).toBeUndefined();
    expect(repeatedManual.id).toBe(manual.id);
    expect(service.getSchedule('operator-controls')?.enabled).toBe(false);

    service.enable(
      'operator-controls',
      new Date('2026-01-11T00:00:00.000Z'),
    );
    expect(service.getSchedule('operator-controls')).toMatchObject({
      enabled: true,
      activeRunId: manual.id,
    });
  });

  it('does not transfer a fresh run-now claim to another owner', () => {
    const service = createService();
    service.register({
      processName: 'manual-owner',
      sourceSystem: 'hr',
      recurrence: {
        type: 'daily',
        localTime: '01:00',
      },
      timeZone: 'UTC',
    }, new Date('2026-01-10T00:00:00.000Z'));
    service.runNow(
      'manual-owner',
      'worker-a',
      new Date('2026-01-10T00:30:00.000Z'),
    );

    expect(service.runNow(
      'manual-owner',
      'worker-b',
      new Date('2026-01-10T00:31:00.000Z'),
    )).toBeUndefined();
  });
});
