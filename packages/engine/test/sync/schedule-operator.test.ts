// SPDX-License-Identifier: Apache-2.0
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  initializeDatabase,
  openSyncPersistence,
} from '../../src/persistence/database.js';
import { SyncPersistenceCommandError } from '../../src/contracts/sync-persistence.js';
import { SyncScheduleOperatorService } from '../../src/sync/schedule-operator.js';
import { SyncScheduleService } from '../../src/sync/schedule.js';

const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe('Sync Schedule operator service', () => {
  it('inspects recurrence, due state, active work, and the Bootstrap gate', () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'schedule-operator-'));
    directories.push(directory);
    const databasePath = path.join(directory, 'app.db');
    const database = initializeDatabase(databasePath);
    new SyncScheduleService(database).register({
      processName: 'accounts-hourly',
      sourceSystem: 'accounts',
      eventType: 'sync-schedule',
      bootstrapPolicy: 'required-once',
      recurrence: { type: 'hourly', minute: 15 },
      timeZone: 'UTC',
      enabled: true,
    }, new Date('2026-01-01T00:00:00.000Z'));
    database.close();
    const persistence = openSyncPersistence({
      driver: 'sqlite',
      connection: databasePath,
    });

    try {
      const operator = new SyncScheduleOperatorService(persistence);
      const inspection = operator.inspect('accounts-hourly', {
        now: new Date('2026-01-01T00:20:00.000Z'),
      });

      expect(inspection).toMatchObject({
        processName: 'accounts-hourly',
        enabled: false,
        recurrence: { type: 'hourly', minute: 15 },
        timeZone: 'UTC',
        due: true,
        bootstrapGate: {
          policy: 'required-once',
          required: true,
        },
      });
      expect(inspection.revision).toMatch(/\S/);
      expect(operator.inspect('accounts-hourly', {
        now: new Date('2026-01-01T00:20:00.000Z'),
      }).revision).toBe(inspection.revision);
      expect(operator.inspect('accounts-hourly').activeRunId).toBeUndefined();
    } finally {
      persistence.close();
    }
  });

  it('enables and disables a registered schedule', () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'schedule-operator-'));
    directories.push(directory);
    const databasePath = path.join(directory, 'app.db');
    const database = initializeDatabase(databasePath);
    new SyncScheduleService(database).register({
      processName: 'accounts-hourly',
      sourceSystem: 'accounts',
      recurrence: { type: 'hourly', minute: 15 },
      timeZone: 'UTC',
      enabled: false,
    }, new Date('2026-01-01T00:00:00.000Z'));
    database.close();
    const persistence = openSyncPersistence({
      driver: 'sqlite',
      connection: databasePath,
    });

    try {
      const operator = new SyncScheduleOperatorService(persistence);

      expect(operator.enable('accounts-hourly', {
        now: new Date('2026-01-01T00:20:00.000Z'),
      }).enabled).toBe(true);
      expect(operator.disable('accounts-hourly').enabled).toBe(false);
    } finally {
      persistence.close();
    }
  });

  it('updates recurrence and time zone through Sync Persistence', () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'schedule-operator-'));
    directories.push(directory);
    const databasePath = path.join(directory, 'app.db');
    const database = initializeDatabase(databasePath);
    new SyncScheduleService(database).register({
      processName: 'accounts-hourly',
      sourceSystem: 'accounts',
      recurrence: { type: 'hourly', minute: 15 },
      timeZone: 'UTC',
      enabled: true,
    }, new Date('2026-01-01T00:00:00.000Z'));
    database.close();
    const persistence = openSyncPersistence({
      driver: 'sqlite',
      connection: databasePath,
    });

    try {
      const before = persistence.inspectSyncSchedule({
        processName: 'accounts-hourly',
      });
      const updated = persistence.updateSyncScheduleRecurrence({
        processName: 'accounts-hourly',
        recurrence: { type: 'daily', localTime: '09:30' },
        timeZone: 'America/New_York',
        expectedRevision: before.revision,
        now: new Date('2026-01-01T12:00:00.000Z'),
      });

      expect(updated).toMatchObject({
        processName: 'accounts-hourly',
        recurrence: { type: 'daily', localTime: '09:30' },
        timeZone: 'America/New_York',
        nextDueAt: '2026-01-01T14:30:00.000Z',
      });
      expect(updated.revision).not.toBe(before.revision);
      expect(persistence.inspectSyncSchedule({
        processName: 'accounts-hourly',
      }).revision).toBe(updated.revision);
    } finally {
      persistence.close();
    }
  });

  it('rejects a stale recurrence edit without changing schedule state', () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'schedule-operator-'));
    directories.push(directory);
    const databasePath = path.join(directory, 'app.db');
    const database = initializeDatabase(databasePath);
    new SyncScheduleService(database).register({
      processName: 'accounts-hourly',
      sourceSystem: 'accounts',
      recurrence: { type: 'hourly', minute: 15 },
      timeZone: 'UTC',
      enabled: true,
    }, new Date('2026-01-01T00:00:00.000Z'));
    database.close();
    const persistence = openSyncPersistence({
      driver: 'sqlite',
      connection: databasePath,
    });
    const inspectionOptions = {
      processName: 'accounts-hourly',
      now: new Date('2026-01-01T00:20:00.000Z'),
    };

    try {
      const before = persistence.inspectSyncSchedule(inspectionOptions);
      let error: unknown;
      try {
        persistence.updateSyncScheduleRecurrence({
          processName: 'accounts-hourly',
          recurrence: { type: 'daily', localTime: '09:30' },
          timeZone: 'America/New_York',
          expectedRevision: 'stale-revision',
          now: new Date('2026-01-01T12:00:00.000Z'),
        });
      } catch (caught) {
        error = caught;
      }

      expect(error).toBeInstanceOf(SyncPersistenceCommandError);
      expect(error).toMatchObject({ code: 'STALE_REVISION' });
      expect(persistence.inspectSyncSchedule(inspectionOptions)).toEqual(before);
    } finally {
      persistence.close();
    }
  });

  it('validates recurrence and time zone without changing schedule state', () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'schedule-operator-'));
    directories.push(directory);
    const databasePath = path.join(directory, 'app.db');
    const database = initializeDatabase(databasePath);
    new SyncScheduleService(database).register({
      processName: 'accounts-hourly',
      sourceSystem: 'accounts',
      recurrence: { type: 'hourly', minute: 15 },
      timeZone: 'UTC',
      enabled: true,
    }, new Date('2026-01-01T00:00:00.000Z'));
    database.close();
    const persistence = openSyncPersistence({
      driver: 'sqlite',
      connection: databasePath,
    });
    const inspectionOptions = {
      processName: 'accounts-hourly',
      now: new Date('2026-01-01T00:20:00.000Z'),
    };

    try {
      const before = persistence.inspectSyncSchedule(inspectionOptions);

      expect(() => persistence.updateSyncScheduleRecurrence({
        processName: 'accounts-hourly',
        recurrence: { type: 'weekly' },
        timeZone: 'UTC',
        expectedRevision: before.revision,
      })).toThrow();
      expect(() => persistence.updateSyncScheduleRecurrence({
        processName: 'accounts-hourly',
        recurrence: { type: 'daily', localTime: '09:30' },
        timeZone: 'Not/A_Time_Zone',
        expectedRevision: before.revision,
      })).toThrow('Invalid IANA time zone');
      expect(persistence.inspectSyncSchedule(inspectionOptions)).toEqual(before);
    } finally {
      persistence.close();
    }
  });

  it('preserves active occurrence and Trigger during a recurrence edit', () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'schedule-operator-'));
    directories.push(directory);
    const databasePath = path.join(directory, 'app.db');
    const database = initializeDatabase(databasePath);
    new SyncScheduleService(database).register({
      processName: 'accounts-daily',
      sourceSystem: 'accounts',
      recurrence: { type: 'daily', localTime: '01:00' },
      timeZone: 'UTC',
      enabled: true,
    }, new Date('2026-01-01T00:00:00.000Z'));
    database.close();
    const persistenceBeforeClose = openSyncPersistence({
      driver: 'sqlite',
      connection: databasePath,
    });
    const accepted = persistenceBeforeClose.requestManualSyncRun({
      processName: 'accounts-daily',
      requestedAt: new Date('2026-01-01T00:30:00.000Z'),
    });
    persistenceBeforeClose.close();
    if (!accepted.accepted) {
      throw new Error('Expected manual run to be accepted');
    }

    const persistence = openSyncPersistence({
      driver: 'sqlite',
      connection: databasePath,
    });
    try {
      const before = persistence.inspectSyncSchedule({
        processName: 'accounts-daily',
      });
      const updated = persistence.updateSyncScheduleRecurrence({
        processName: 'accounts-daily',
        recurrence: { type: 'hourly', minute: 0 },
        timeZone: 'UTC',
        expectedRevision: before.revision,
        now: new Date('2026-01-01T00:45:00.000Z'),
      });

      expect(updated).toMatchObject({
        enabled: true,
        activeRunId: accepted.runId,
        lastOccurrenceAt: '2026-01-01T00:30:00.000Z',
        nextDueAt: '2026-01-01T01:00:00.000Z',
      });
      const verification = initializeDatabase(databasePath);
      try {
        expect(verification.prepare(`
          SELECT scheduled_occurrence_at, trigger_id
          FROM sync_runs
          WHERE id = ?
        `).get(accepted.runId)).toEqual({
          scheduled_occurrence_at: '2026-01-01T00:30:00.000Z',
          trigger_id: accepted.triggerId,
        });
      } finally {
        verification.close();
      }
    } finally {
      persistence.close();
    }
  });

  it('accepts durable run-now work and rejects an already-active schedule', () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'schedule-operator-'));
    directories.push(directory);
    const databasePath = path.join(directory, 'app.db');
    const database = initializeDatabase(databasePath);
    new SyncScheduleService(database).register({
      processName: 'accounts-hourly',
      sourceSystem: 'accounts',
      recurrence: { type: 'hourly', minute: 15 },
      timeZone: 'UTC',
      enabled: true,
    }, new Date('2026-01-01T00:00:00.000Z'));
    database.close();
    const persistence = openSyncPersistence({
      driver: 'sqlite',
      connection: databasePath,
    });

    try {
      const operator = new SyncScheduleOperatorService(persistence);
      const accepted = operator.runNow('accounts-hourly', {
        now: new Date('2026-01-01T00:20:00.000Z'),
      });

      expect(accepted).toMatchObject({
        accepted: true,
        status: 'ACCEPTED',
        processName: 'accounts-hourly',
        scheduledOccurrenceAt: '2026-01-01T00:20:00.000Z',
      });
      expect(accepted.runId).toMatch(/\S/);
      expect(accepted.triggerId).toMatch(/\S/);
      expect(operator.inspect('accounts-hourly').activeRunId)
        .toBe(accepted.runId);
      expect(() => operator.runNow('accounts-hourly', {
        now: new Date('2026-01-01T00:21:00.000Z'),
      })).toThrow(`Sync Schedule accounts-hourly already has active Sync Run ${accepted.runId}`);
    } finally {
      persistence.close();
    }
  });

  it('rejects disabled and Bootstrap-gated schedules without active work', () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'schedule-operator-'));
    directories.push(directory);
    const databasePath = path.join(directory, 'app.db');
    const database = initializeDatabase(databasePath);
    const schedules = new SyncScheduleService(database);
    schedules.register({
      processName: 'disabled-process',
      sourceSystem: 'source',
      recurrence: { type: 'hourly', minute: 0 },
      timeZone: 'UTC',
      enabled: false,
    }, new Date('2026-01-01T00:00:00.000Z'));
    schedules.register({
      processName: 'bootstrap-process',
      sourceSystem: 'source',
      bootstrapPolicy: 'required-once',
      recurrence: { type: 'hourly', minute: 0 },
      timeZone: 'UTC',
      enabled: true,
    }, new Date('2026-01-01T00:00:00.000Z'));
    database.close();
    const persistence = openSyncPersistence({
      driver: 'sqlite',
      connection: databasePath,
    });

    try {
      const operator = new SyncScheduleOperatorService(persistence);

      expect(() => operator.runNow('disabled-process'))
        .toThrow('Sync Schedule disabled-process is disabled');
      expect(operator.inspect('disabled-process').activeRunId).toBeUndefined();
      expect(() => operator.runNow('bootstrap-process'))
        .toThrow('Sync Schedule bootstrap-process is gated by Bootstrap');
      expect(operator.inspect('bootstrap-process').activeRunId).toBeUndefined();
    } finally {
      persistence.close();
    }
  });
});
