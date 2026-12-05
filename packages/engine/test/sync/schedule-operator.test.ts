// SPDX-License-Identifier: Apache-2.0
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  initializeDatabase,
  openSyncPersistence,
} from '../../src/persistence/database.js';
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

      expect(operator.inspect('accounts-hourly', {
        now: new Date('2026-01-01T00:20:00.000Z'),
      })).toMatchObject({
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
