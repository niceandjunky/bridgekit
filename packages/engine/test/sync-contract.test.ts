// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { AsyncSyncScheduleService } from '../src/sync/async-schedule.js';
import {
  liveAppDatabaseCases,
  openTestAppPersistence,
  openTestReadOnlySyncPersistence,
} from './support/live-app-database.js';

const liveCases = liveAppDatabaseCases();

if (liveCases.length === 0) {
  describe('live Sync contract', () => {
    it.skip('requires a configured server database connection', () => {});
  });
}

describe.each(liveCases)(
  '$driver live Sync contract',
  (testCase) => {
    it('persists schedules and Bootstrap admission under read-only inspection',
      async () => {
        const persistence = await openTestAppPersistence(testCase);
        const processName = `matrix-sync-${randomUUID()}`;
        const definition = {
          processName,
          sourceSystem: 'matrix-source',
          eventType: 'matrix.sync',
          bootstrapPolicy: 'required-once' as const,
          recurrence: { type: 'hourly' as const, minute: 0 },
          timeZone: 'UTC',
        };
        try {
          const service = new AsyncSyncScheduleService(persistence);
          await service.register(
            definition,
            new Date('2026-02-03T04:05:06.000Z'),
          );
          const waiting = await persistence.sync.inspectBootstrap({
            processName,
          });
          expect(waiting.phase).toBe('AWAITING_START');
          await expect(service.advance(definition, {
            owner: 'matrix-worker',
            now: new Date('2026-02-03T05:01:00.000Z'),
            processClaim: vi.fn(),
          })).resolves.toEqual({
            status: 'BOOTSTRAP_GATED',
            processName,
          });

          const started = await persistence.sync.startBootstrap({
            processName,
            bootstrapRunId: waiting.bootstrapRunId,
            expectedRevision: waiting.revision,
          });
          expect(started.phase).toBe('BOOTSTRAPPING');

          const inspection = await openTestReadOnlySyncPersistence(testCase);
          try {
            await expect(inspection.inspectSyncSchedule({
              processName,
            })).resolves.toMatchObject({
              processName,
              bootstrapGate: {
                policy: 'required-once',
                required: true,
              },
            });
            await expect(inspection.enableSyncSchedule({
              processName,
              now: new Date('2026-02-03T05:02:00.000Z'),
            })).rejects.toThrow(
              'Read-only APP Database inspection cannot mutate state',
            );
          } finally {
            await inspection.close();
          }
        } finally {
          await persistence.execute(
            'DELETE FROM sync_bootstrap_runs WHERE process_name = ?',
            [processName],
          );
          await persistence.execute(
            'DELETE FROM sync_schedules WHERE process_name = ?',
            [processName],
          );
          await persistence.close();
        }
      });
  },
);
