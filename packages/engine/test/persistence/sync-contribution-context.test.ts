// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import {
  initializeDatabase,
  type DatabaseConnection,
} from '../../src/persistence/database.js';
import {
  createEntityPersistenceContribution,
} from '../../src/contracts/entity-persistence.js';
import type {
  SyncPersistenceContributionContext,
} from '../../src/contracts/sync-persistence.js';
import {
  SyncScheduleService,
} from '../../src/sync/schedule.js';

interface ContextRepository {
  load(database: unknown, id: string): string;
}

describe('Sync persistence contribution context', () => {
  it.each([
    {
      name: 'incomplete evidence',
      mutateEvidence: (database: DatabaseConnection) => {
        database.prepare(`
          DELETE FROM sync_logs
          WHERE polling_run_id = 'failure-poll'
        `).run();
      },
      pollingStatus: 'FAILED',
      pollingError: 'complete snapshot evidence',
      failureMessage: 'complete snapshot evidence',
    },
    {
      name: 'evidence revision drift',
      mutateEvidence: (database: DatabaseConnection) => {
        database.exec(`
          CREATE TRIGGER mutate_reconciliation_poll_evidence
          AFTER UPDATE OF status ON reconciliation_runs
          WHEN NEW.status = 'SUCCESS'
          BEGIN
            DELETE FROM sync_logs
            WHERE polling_run_id = 'failure-poll';
          END
        `);
      },
      pollingStatus: 'SUCCESS',
      pollingError: null,
      failureMessage: 'changed during reconciliation',
    },
  ])('persists reconciliation $name failure without exposing a handoff',
    async ({
      mutateEvidence,
      pollingStatus,
      pollingError,
      failureMessage,
    }) => {
      const database = initializeDatabase(':memory:');
      const processName = 'failure-handoff';
      const service = new SyncScheduleService(database);
      try {
        database.exec(`
          INSERT INTO systems (id, name, type)
          VALUES
            ('failure-source', 'Failure source', 'api'),
            ('failure-target', 'Failure target', 'api');
          INSERT INTO entities (id, name, zod_schema)
          VALUES ('failure-record', 'Failure record', '{}');
        `);
        const definition = {
          processName,
          sourceSystem: 'failure-source',
          eventType: 'failure.sync',
          bootstrapPolicy: 'none' as const,
          recurrence: { type: 'hourly' as const, minute: 0 },
          timeZone: 'UTC',
        };
        service.register(definition, new Date('2026-01-10T10:05:00.000Z'));

        const outcome = await service.advance(definition, {
          owner: 'failure-worker',
          now: new Date('2026-01-10T11:01:00.000Z'),
          processClaim: async (claim) => {
            await database.sync.acquirePolling({
              pollingRunId: 'failure-poll',
              system: {
                id: 'failure-source',
                name: 'Failure source',
                connectionType: 'api',
              },
              entity: {
                id: 'failure-record',
                name: 'Failure record',
                schema: {},
              },
              syncRunId: claim.id,
              failureName: 'Failure snapshot',
              emptySnapshotMessage: 'Failure snapshot was empty',
              loadRecords: async () => [{
                id: 'failure-log',
                externalId: 'record-1',
                identifier: null,
                mappingExternalIdAliases: [],
                identityProjection: { id: 'record-1' },
                transferProjection: { id: 'record-1' },
                sourceRepresentation: { id: 'record-1' },
                observationMetadata: {},
              }],
            });
            mutateEvidence(database);
            return {
              pollingRunId: 'failure-poll',
              reconciliation: {
                sourceSystemId: 'failure-source',
                targetSystemId: 'failure-target',
                entityId: 'failure-record',
                matchedCount: 0,
                unmappedCount: 0,
                pendingManualReviewCount: 0,
                status: 'SUCCESS',
                policySatisfied: true,
              },
            };
          },
        });

        expect(outcome).toMatchObject({
          status: 'RETRY_RELEASED',
          processName,
        });
        expect(database.prepare(`
          SELECT status, error_message
          FROM polling_runs
          WHERE id = 'failure-poll'
        `).get()).toMatchObject({
          status: pollingStatus,
          error_message: pollingError === null
            ? null
            : expect.stringContaining(pollingError),
        });
        expect(database.prepare(`
          SELECT status, status_message
          FROM reconciliation_runs
        `).get()).toMatchObject({
          status: 'PARTIAL',
          status_message: expect.stringContaining(
            failureMessage,
          ),
        });
        expect(database.prepare(`
          SELECT phase
          FROM sync_runs
          WHERE process_name = ?
        `).get(processName)).toEqual({
          phase: 'PENDING_POLL',
        });
      } finally {
        database.close();
      }
    });

  it('fails closed when contributed polling evidence is not fully published',
    async () => {
      const database = initializeDatabase(':memory:');
      try {
        database.exec(`
          INSERT INTO systems (id, name, type)
          VALUES ('source', 'Source', 'api');
          INSERT INTO entities (id, name, zod_schema)
          VALUES ('record', 'Record', '{}');
          INSERT INTO polling_runs (
            id, system_id, entity_id, sync_run_id, record_count, status
          ) VALUES (
            'stale-poll', 'source', 'record', 'sync-run', 1, 'FAILED'
          );
          INSERT INTO sync_logs (
            id, system_id, entity_id, external_id, identifier, payload,
            identity_projection, transfer_projection, source_representation,
            observation_metadata, sync_run_id, polling_run_id
          ) VALUES (
            'stale-log', 'source', 'record', 'record-1', NULL, '{}',
            '{}', '{}', '{}', '{}', 'sync-run', 'stale-poll'
          );
        `);

        await expect(database.sync.acquirePolling({
          pollingRunId: 'current-poll',
          system: { id: 'source', name: 'Source', connectionType: 'api' },
          entity: { id: 'record', name: 'Record', schema: {} },
          syncRunId: 'sync-run',
          failureName: 'Polling failed',
          emptySnapshotMessage: 'Polling was empty',
          loadRecords: async () => [{
            id: 'current-log',
            externalId: 'record-1',
            identifier: null,
            mappingExternalIdAliases: [],
            identityProjection: { id: 'record-1' },
            transferProjection: { id: 'record-1' },
            sourceRepresentation: { id: 'record-1' },
            observationMetadata: {},
          }],
        })).rejects.toThrow(/complete snapshot evidence/u);

        expect(database.prepare(`
          SELECT status, record_count, error_message
          FROM polling_runs
          WHERE id = 'current-poll'
        `).get()).toMatchObject({
          status: 'FAILED',
          record_count: 0,
        });
      } finally {
        database.close();
      }
    });

  it('preserves the polling progress parsing error as the public cause',
    async () => {
      const database = initializeDatabase(':memory:');
      try {
        database.exec(`
          INSERT INTO systems (id, name, type)
          VALUES ('source', 'Source', 'api');
          INSERT INTO entities (id, name, zod_schema)
          VALUES ('record', 'Record', '{}');
          INSERT INTO polling_runs (
            id, system_id, entity_id, sync_run_id, record_count, status
          ) VALUES (
            'corrupt-progress',
            'source',
            'record',
            'sync-run',
            0,
            'RUNNING'
          );
          INSERT INTO polling_pages (
            polling_run_id, page_index, checkpoint_before,
            checkpoint_after, records
          ) VALUES (
            'corrupt-progress',
            0,
            NULL,
            '{"page":1}',
            'not-json'
          );
        `);

        const error = await database.sync.acquirePolling({
          pollingRunId: 'corrupt-progress',
          system: { id: 'source', name: 'Source', connectionType: 'api' },
          entity: { id: 'record', name: 'Record', schema: {} },
          syncRunId: 'sync-run',
          failureName: 'Polling failed',
          emptySnapshotMessage: 'Polling was empty',
          loadRecords: async () => [],
        }).then(
          () => undefined,
          (reason: unknown) => reason,
        );

        expect(error).toBeInstanceOf(Error);
        expect((error as Error & { cause?: unknown }).cause)
          .toBeInstanceOf(SyntaxError);
      } finally {
        database.close();
      }
    });

  it('persists a snapshot contribution failure as Poll Run failure', async () => {
    const database = initializeDatabase(':memory:');
    try {
      await expect(database.sync.acquirePolling({
        pollingRunId: 'failed-poll',
        system: { id: 'source', name: 'Source', connectionType: 'api' },
        entity: { id: 'record', name: 'Record', schema: {} },
        syncRunId: 'failed-sync',
        failureName: 'Snapshot failed',
        emptySnapshotMessage: 'Snapshot was empty',
        loadRecords: async () => {
          throw new Error('Source pagination stopped on page 2');
        },
      })).rejects.toThrow(
        /Snapshot failed: Source pagination stopped on page 2/u,
      );

      expect(database.prepare(`
        SELECT status, record_count, error_message
        FROM polling_runs
        WHERE id = 'failed-poll'
      `).get()).toEqual({
        status: 'FAILED',
        record_count: 0,
        error_message:
          'Snapshot failed: Source pagination stopped on page 2',
      });
      expect(database.prepare(`
        SELECT COUNT(*) AS count
        FROM sync_logs
        WHERE polling_run_id = 'failed-poll'
      `).get()).toEqual({ count: 0 });
    } finally {
      database.close();
    }
  });

  it('invalidates completed polling when durable evidence is missing',
    async () => {
      const database = initializeDatabase(':memory:');
      try {
        const input = {
          pollingRunId: 'complete-poll',
          system: { id: 'source', name: 'Source', connectionType: 'api' },
          entity: { id: 'record', name: 'Record', schema: {} },
          syncRunId: 'complete-sync',
          failureName: 'Polling failed',
          emptySnapshotMessage: 'Polling was empty',
          loadRecords: async () => [{
            id: 'complete-log',
            externalId: 'record-1',
            identifier: null,
            mappingExternalIdAliases: [],
            identityProjection: { id: 'record-1' },
            transferProjection: { id: 'record-1' },
            sourceRepresentation: { id: 'record-1' },
            observationMetadata: {},
          }],
        } as const;
        await database.sync.acquirePolling(input);
        database.prepare(`
          DELETE FROM sync_logs
          WHERE polling_run_id = 'complete-poll'
        `).run();

        await expect(database.sync.acquirePolling(input)).rejects.toThrow(
          /complete snapshot evidence/u,
        );
        expect(database.prepare(`
          SELECT status, error_message
          FROM polling_runs
          WHERE id = 'complete-poll'
        `).get()).toMatchObject({
          status: 'FAILED',
          error_message: expect.stringContaining(
            'complete snapshot evidence',
          ),
        });
      } finally {
        database.close();
      }
    });

  it('exposes semantic sync and database-bound entity repositories only', () => {
    const entityPersistence = createEntityPersistenceContribution({
      repositories: [{
        name: 'RecordRepository',
        entity: 'Record',
        repository: {
          load(database: unknown, id: string) {
            expect(database).toBeInstanceOf(Object);
            return `bound:${id}`;
          },
        } satisfies ContextRepository,
      }],
    });
    let received: SyncPersistenceContributionContext | undefined;
    const database: DatabaseConnection = initializeDatabase(
      ':memory:',
      undefined,
      entityPersistence,
      (context) => {
        received = context;
        return {};
      },
    );
    try {
      expect(received).toBeDefined();
      expect(Object.keys(received!)).toEqual(['sync', 'entities']);
      expect(received!.sync).toBe(database.sync);
      expect(received!.sync).not.toHaveProperty('database');
      expect(received!.sync).not.toHaveProperty('persistence');
      expect(received).not.toHaveProperty('database');
      expect(received).not.toHaveProperty('prepare');
      expect(received).not.toHaveProperty('exec');
      expect(received).not.toHaveProperty('transaction');
      expect(Object.keys(received!.entities)).toEqual([]);
      expect(received!.entities).not.toHaveProperty('database');
      expect(received!.entities).not.toHaveProperty('prepare');

      const repository =
        received!.entities.getRepository<ContextRepository>(
          'RecordRepository',
        );
      expect(repository.load('record-id')).toBe('bound:record-id');
      expect(Object.getOwnPropertyNames(repository)).toEqual(['load']);
    } finally {
      database.close();
    }
  });
});
