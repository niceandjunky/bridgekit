// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  createSqliteRuntime,
  initializeDatabase,
  openAsyncAppPersistence,
  openReadOnlySyncBootstrapInspection,
  openSyncPersistence,
  type AsyncAppPersistenceSession,
} from '../../src/persistence/database.js';
import {
  openAsyncAppPersistence as openComposedAppPersistence,
  openReadOnlySyncBootstrapInspection as
    openComposedReadOnlySyncBootstrapInspection,
  openSyncPersistence as openComposedSyncPersistence,
} from '../../src/persistence/app-persistence.js';
import {
  createAsyncEntityPersistenceContribution,
} from '../../src/contracts/entity-persistence.js';
import {
  openPostgresAppPersistence,
  openReadOnlyPostgresAppPersistence,
} from '../../src/persistence/postgres-app-persistence.js';
import {
  openMysqlAppPersistence,
  openReadOnlyMysqlAppPersistence,
} from '../../src/persistence/mysql-app-persistence.js';
import {
  mysqlSessionRows as mysqlRows,
  postgresSessionRows as postgresRows,
} from '../support/postgres-schema-fixture.js';
import {
  liveAppDatabaseCases,
  openTestAppPersistence,
  openTestReadOnlySyncPersistence,
} from '../support/live-app-database.js';
import {
  getAsyncEngineIdentityState,
  getSyncEngineIdentityState,
} from '../../src/persistence/engine-identity-state.js';
import {
  getAsyncEngineRetention,
  getSyncEngineRetention,
} from '../../src/persistence/engine-retention.js';
import {
  getSyncEngineSyncLifecycle,
} from '../../src/persistence/engine-sync-lifecycle.js';
import type {
  DatabaseConnectionPort,
} from '../../src/index.js';

describe('dialect-neutral APP Persistence contract boundary', () => {
  it('creates an initialized SQLite runtime through the generic port', () => {
    const database: DatabaseConnectionPort = createSqliteRuntime(':memory:');
    try {
      expect(database.driver).toBe('sqlite');
      expect(database.sync.requestManualSyncRun({
        processName: 'missing-contract-schedule',
      })).toEqual({
        accepted: false,
        status: 'REJECTED',
        processName: 'missing-contract-schedule',
        reason: 'SCHEDULE_NOT_REGISTERED',
      });
    } finally {
      database.close();
    }
  });

  it('composes a remote APP Persistence without loading SQLite', async () => {
    vi.resetModules();
    vi.doMock('better-sqlite3', () => {
      throw new Error('remote composition loaded SQLite');
    });
    try {
      const { openAsyncAppPersistence: openRemotePersistence } = await import(
        '../../src/persistence/app-persistence.js'
      );
      const execute = vi.fn<AsyncAppPersistenceSession['execute']>(
        async (sql) => ({
          rows: postgresRows(sql),
          affectedRows: 0,
        }),
      );
      const session: AsyncAppPersistenceSession = {
        dialect: 'postgres',
        execute,
        transaction: async (operation) => operation(session),
        health: async () => ({ dialect: 'postgres', healthy: true }),
        close: vi.fn().mockResolvedValue(undefined),
      };

      const persistence = await openRemotePersistence({
        driver: 'postgres',
        connection: 'postgres://bridgekit:secret@db/bridgekit',
        session,
      });
      await persistence.close();
      expect(session.close).toHaveBeenCalledOnce();
    } finally {
      vi.doUnmock('better-sqlite3');
      vi.resetModules();
    }
  });

  it('loads independently of SQLite and composition', async () => {
    vi.resetModules();
    vi.doMock('better-sqlite3', () => {
      throw new Error('APP contracts loaded SQLite');
    });
    try {
      const contractModule = await import(
        '../../src/persistence/app-persistence-contract.js'
      );
      expect(contractModule.TriggerLogError).toBeTypeOf('function');
    } finally {
      vi.doUnmock('better-sqlite3');
      vi.resetModules();
    }
  });

  it('loads the SQLite adapter without loading APP composition', async () => {
    vi.resetModules();
    vi.doMock('../../src/persistence/app-persistence.js', () => {
      throw new Error('SQLite adapter loaded APP composition');
    });
    try {
      const { initializeDatabase } = await import(
        '../../src/persistence/sqlite-app-persistence.js'
      );
      const persistence = initializeDatabase(':memory:');
      try {
        expect(persistence.driver).toBe('sqlite');
      } finally {
        persistence.close();
      }
    } finally {
      vi.doUnmock('../../src/persistence/app-persistence.js');
      vi.resetModules();
    }
  });

  it('preserves synchronous SQLite behavior through semantic delegation',
    () => {
      const database = initializeDatabase(':memory:');
      try {
        database.exec(`
          INSERT INTO entities (id, name, zod_schema)
          VALUES ('contract-entity', 'contract-entity', '{}');
          INSERT INTO systems (id, name, type)
          VALUES (
            'contract-system',
            'contract-system',
            'contract'
          );
        `);
        const identity = getSyncEngineIdentityState(database);
        const lifecycle = getSyncEngineSyncLifecycle(database);
        const retention = getSyncEngineRetention(database);
        expect(lifecycle).not.toHaveProperty('listLatestSyncLogs');
        expect(lifecycle).not.toHaveProperty('prepare');
        expect(lifecycle).not.toHaveProperty('transaction');

        identity.replaceMapping({
          entityId: 'contract-entity',
          internalId: 'contract-internal',
          systemId: 'contract-system',
          externalId: 'contract-external',
        });

        expect(identity.resolveTargetMapping({
          entityId: 'contract-entity',
          internalId: 'contract-internal',
          targetSystemId: 'contract-system',
        })).toBe('contract-external');
        expect(lifecycle.requestManualSyncRun({
          processName: 'missing-contract-schedule',
        })).toEqual({
          accepted: false,
          status: 'REJECTED',
          processName: 'missing-contract-schedule',
          reason: 'SCHEDULE_NOT_REGISTERED',
        });
        expect(retention.cleanup({
          tarRetentionDays: 30,
          syncRetentionDays: 30,
        })).toEqual({
          tarRecordsDeleted: 0,
          syncRecordsDeleted: 0,
        });
      } finally {
        database.close();
      }
    });

});

describe('APP Persistence composition', () => {
  it.each(['postgres', 'mysql', 'mariadb'] as const)(
    'opens %s Sync Bootstrap inspection read-only',
    async (driver) => {
      const session = createFakeRemoteSession(driver);

      const inspection = await openReadOnlySyncBootstrapInspection({
        driver,
        connection: `${driver}://bridgekit:secret@db/bridgekit`,
        session,
      });

      await inspection.close();
      expect(session.close).toHaveBeenCalledOnce();
    },
  );

  it('prefers a supplied session over session acquisition fallbacks', async () => {
    const session = createFakePostgresSession();
    const sessionFactory = vi.fn<
      NonNullable<Parameters<typeof openAsyncAppPersistence>[0][
        'sessionFactory'
      ]>
    >();

    const persistence = await openAsyncAppPersistence({
      driver: 'postgres',
      connection: 'postgres://bridgekit:secret@db/bridgekit',
      session,
      sessionFactory,
      sessionModule: 'not-imported',
    });
    await persistence.close();

    expect(sessionFactory).not.toHaveBeenCalled();
  });

  it('prefers a session factory over a serializable module', async () => {
    const session = createFakePostgresSession();
    const sessionFactory = vi.fn(async () => session);

    const persistence = await openAsyncAppPersistence({
      driver: 'postgres',
      connection: 'postgres://bridgekit:secret@db/bridgekit',
      sessionFactory,
      sessionModule: 'not-imported',
    });
    await persistence.close();

    expect(sessionFactory).toHaveBeenCalledOnce();
  });

  it('loads a serializable session module when no session is supplied',
    async () => {
      const session = createFakePostgresSession();
      const moduleState = globalThis as typeof globalThis & {
        bridgekitCompositionSession?: AsyncAppPersistenceSession;
      };
      moduleState.bridgekitCompositionSession = session;
      try {
        const persistence = await openAsyncAppPersistence({
          driver: 'postgres',
          connection: 'postgres://bridgekit:secret@db/bridgekit',
          sessionModule:
            'data:text/javascript,export async function ' +
            'createDatabaseAdapter(){return ' +
            'globalThis.bridgekitCompositionSession}',
        });
        await persistence.close();
        expect(session.close).toHaveBeenCalledOnce();
      } finally {
        delete moduleState.bridgekitCompositionSession;
      }
    });

  it('closes a mismatched supplied session before rejecting it', async () => {
    const session = createFakePostgresSession();

    await expect(openAsyncAppPersistence({
      driver: 'mysql',
      connection: 'mysql://bridgekit:secret@db/bridgekit',
      session,
    })).rejects.toThrow(
      'APP Database session dialect postgres does not match ' +
        'a MySQL-family persistence driver',
    );
    expect(session.close).toHaveBeenCalledOnce();
  });

  it.each(['postgres', 'mysql', 'mariadb'] as const)(
    'closes a %s session when read-only adapter setup fails',
    async (driver) => {
      const session = createFakeRemoteSession(driver);

      await expect(openReadOnlySyncBootstrapInspection({
        driver,
        connection: `${driver}://bridgekit:secret@db/bridgekit`,
        session,
      }, undefined, () => {
        throw new Error('fixture Sync contribution failure');
      })).rejects.toThrow('fixture Sync contribution failure');
      expect(session.close).toHaveBeenCalledOnce();
    },
  );

  it('closes the session if persistence adapter construction fails', async () => {
    const setupError = new Error('fixture Sync contribution failure');
    const session = createFakePostgresSession();

    await expect(openAsyncAppPersistence({
      driver: 'postgres',
      connection: 'postgres://bridgekit:secret@db/bridgekit',
      session,
      syncContributions: () => {
        throw setupError;
      },
    })).rejects.toBe(setupError);
    expect(session.close).toHaveBeenCalledOnce();
  });

  it('closes the session after dependent migration setup fails', async () => {
    const setupError = new Error('fixture entity migration failure');
    const session = createFakePostgresSession();
    const entityPersistence = createAsyncEntityPersistenceContribution({
      migrations: [{
        name: 'fixture-failing-migration',
        apply: () => {
          throw setupError;
        },
      }],
    });

    await expect(openAsyncAppPersistence({
      driver: 'postgres',
      connection: 'postgres://bridgekit:secret@db/bridgekit',
      entityPersistence,
      session,
    })).rejects.toThrow('fixture entity migration failure');
    expect(session.close).toHaveBeenCalledOnce();
  });

  it('requires an acquisition dependency for the selected Current type',
    async () => {
      await expect(openAsyncAppPersistence({
        driver: 'mysql',
        connection: 'mysql://bridgekit:secret@db/bridgekit',
      })).rejects.toThrow(
        'APP Database Connection Type mysql is Current but requires a ' +
          'Baseline Database Session factory or module',
      );
    });

  it('rejects mismatched configuration before invoking its session factory',
    async () => {
      const sessionFactory = vi.fn(async () => createFakePostgresSession());

      await expect(openAsyncAppPersistence({
        driver: 'postgres',
        connection: 'postgres://bridgekit:secret@db/bridgekit',
        databaseConfiguration: {
          type: 'mysql',
          connectionString: 'mysql://bridgekit:secret@db/bridgekit',
          tls: { enabled: false, rejectUnauthorized: true },
          pool: {
            maxConnections: 5,
            acquisitionTimeoutMs: 5000,
            idleTimeoutMs: 30000,
          },
        },
        sessionFactory,
      })).rejects.toThrow(
        'APP Database Connection Type mysql does not match selected ' +
          'Connection Type postgres',
      );
      expect(sessionFactory).not.toHaveBeenCalled();
    });

  it('preserves setup failure when closing the acquired session also fails',
    async () => {
      const setupError = new Error('fixture Sync contribution failure');
      const cleanupError = new Error('fixture session close failure');
      const session = createFakePostgresSession();
      session.close = vi.fn().mockRejectedValue(cleanupError);

      await expect(openSyncPersistence({
        driver: 'postgres',
        connection: 'postgres://bridgekit:secret@db/bridgekit',
        readonly: true,
        session,
      }, undefined, () => {
        throw setupError;
      })).rejects.toMatchObject({
        cause: cleanupError,
        errors: [setupError, cleanupError],
        message: setupError.message,
        name: 'AggregateError',
      });
    });

  it('re-exports the composed persistence openers without adaptation', () => {
    expect(openAsyncAppPersistence).toBe(openComposedAppPersistence);
    expect(openReadOnlySyncBootstrapInspection)
      .toBe(openComposedReadOnlySyncBootstrapInspection);
    expect(openSyncPersistence).toBe(openComposedSyncPersistence);
  });
});

describe.each(['postgres', 'mysql', 'mariadb'] as const)(
  '%s remote APP persistence execution contract',
  (driver) => {
    it('rejects a Database Session for another dialect', async () => {
      const mismatchDialect = driver === 'postgres' ? 'mysql' : 'postgres';
      const session: AsyncAppPersistenceSession = {
        dialect: mismatchDialect,
        execute: vi.fn(async () => ({ rows: [], affectedRows: 0 })),
        transaction: async (operation) => operation(session),
        health: async () => ({
          dialect: mismatchDialect,
          healthy: true,
        }),
        close: vi.fn().mockResolvedValue(undefined),
      };

      await expect(driver === 'postgres'
        ? openPostgresAppPersistence(session)
        : openMysqlAppPersistence(session),
      ).rejects.toThrow('does not match');
      expect(session.close).not.toHaveBeenCalled();
      expect(() => driver === 'postgres'
        ? openReadOnlyPostgresAppPersistence(session)
        : openReadOnlyMysqlAppPersistence(session),
      ).toThrow('does not match');
    });

    it('leaves failed-session cleanup to APP Persistence composition',
      async () => {
      const session: AsyncAppPersistenceSession = {
        dialect: driver,
        execute: vi.fn(async () => ({ rows: [], affectedRows: 0 })),
        transaction: async (operation) => operation(session),
        health: async () => ({ dialect: driver, healthy: true }),
        close: vi.fn().mockResolvedValue(undefined),
      };

      await expect(driver === 'postgres'
        ? openPostgresAppPersistence(
            session,
            undefined,
            undefined,
            () => {
              throw new Error('fixture adapter construction failure');
            },
          )
        : openMysqlAppPersistence(
            session,
            undefined,
            undefined,
            () => {
              throw new Error('fixture adapter construction failure');
            },
          ),
      ).rejects.toThrow('fixture adapter construction failure');
      expect(session.close).not.toHaveBeenCalled();
    });

    it('rejects side-effecting SELECT statements during read-only inspection',
      async () => {
        const execute = vi.fn<
          AsyncAppPersistenceSession['execute']
        >(async () => ({ rows: [], affectedRows: 0 }));
        const session: AsyncAppPersistenceSession = {
          dialect: driver,
          execute,
          transaction: async (operation) => operation(session),
          health: async () => ({ dialect: driver, healthy: true }),
          close: vi.fn().mockResolvedValue(undefined),
        };
        const persistence = driver === 'postgres'
          ? openReadOnlyPostgresAppPersistence(session)
          : openReadOnlyMysqlAppPersistence(session);
        const statements = driver === 'postgres'
          ? [
              "SELECT nextval('inspection_sequence')",
              'SELECT pg_advisory_lock/**/(1)',
            ]
          : [
              "SELECT GET_LOCK('inspection-lock', 10)",
              "SELECT RELEASE_LOCK/**/('inspection-lock')",
              "SELECT /*! GET_LOCK('inspection-lock', 10) */",
              "SELECT /*M! GET_LOCK('inspection-lock', 10) */",
            ];
        for (const sql of statements) {
          await expect(persistence.execute(sql)).rejects.toThrow(
            'Read-only APP Database inspection cannot mutate state',
          );
        }
        expect(execute).not.toHaveBeenCalled();
        await persistence.close();
      });

    it('returns generated Action IDs and resolved canonical identities',
      async () => {
        const execute = vi.fn<
          AsyncAppPersistenceSession['execute']
        >(async (sql) => {
          const statement = String(sql);
          if (
            statement.includes('INSERT INTO actions') &&
            driver === 'postgres'
          ) {
            return {
              rows: [{ id: 'persisted-action-id' }],
              affectedRows: 1,
            };
          }
          if (
            statement.includes('SELECT id') &&
            statement.includes('FROM actions')
          ) {
            return {
              rows: [{ id: 'persisted-action-id' }],
              affectedRows: 0,
            };
          }
          if (
            statement.includes(
              'SELECT internal_id, system_id, external_id, state',
            )
          ) {
            return {
              rows: [{
                internal_id: 'canonical-entity-id',
                system_id: 'system-source',
                external_id: 'external-1',
                state: 'MAPPED',
              }],
              affectedRows: 0,
            };
          }
          return {
            rows: driver === 'postgres'
              ? postgresRows(sql)
              : mysqlRows(sql),
            affectedRows: 1,
          };
        });
        const session: AsyncAppPersistenceSession = {
          dialect: driver,
          execute,
          transaction: async (operation) => operation(session),
          health: async () => ({ dialect: driver, healthy: true }),
          close: vi.fn().mockResolvedValue(undefined),
        };
        const persistence = await openAsyncAppPersistence({
          driver,
          connection: `${driver}://bridgekit:secret@db/bridgekit`,
          session,
        });

        await expect(persistence.tar.logAction(
          'trigger-1',
          0,
          'destination',
          { record: 1 },
          'fixture.operation',
        )).resolves.toBe('persisted-action-id');
        await expect(
          getAsyncEngineIdentityState(persistence).resolveCanonicalIdentity({
            entityId: 'entity-profile',
            systemId: 'system-source',
            externalId: 'external-1',
          }),
        ).resolves.toBe('canonical-entity-id');
        await persistence.close();
      });

    it('resumes remote Polling from staged checkpoint evidence', async () => {
      const observedCheckpoints: unknown[] = [];
      const execute = vi.fn<AsyncAppPersistenceSession['execute']>(
        async (sql) => {
          const statement = String(sql);
          if (
            statement.includes('SELECT checkpoint, diagnostics, next_attempt_at')
          ) {
            return {
              rows: [{
                checkpoint: JSON.stringify({ afterId: 1 }),
                diagnostics: null,
                next_attempt_at: null,
                attempt_count: 1,
              }],
              affectedRows: 0,
            };
          }
          if (
            statement.includes(
              'SELECT page_index, checkpoint_after, records',
            )
          ) {
            return {
              rows: [{
                page_index: 0,
                checkpoint_after: JSON.stringify({ afterId: 1 }),
                records: JSON.stringify([{
                  id: 'record-1',
                  externalId: '1',
                  identifier: null,
                  mappingExternalIdAliases: ['1'],
                  identityProjection: {},
                  transferProjection: {},
                  sourceRepresentation: {},
                  observationMetadata: {},
                }]),
              }],
              affectedRows: 0,
            };
          }
          if (
            statement.includes('SELECT 1 AS present FROM polling_runs')
          ) {
            return {
              rows: [{ present: 1 }],
              affectedRows: 0,
            };
          }
          return {
            rows: driver === 'postgres'
              ? postgresRows(sql)
              : mysqlRows(sql),
            affectedRows: 1,
          };
        },
      );
      const session: AsyncAppPersistenceSession = {
        dialect: driver,
        execute,
        transaction: async (operation) => operation(session),
        health: async () => ({ dialect: driver, healthy: true }),
        close: vi.fn().mockResolvedValue(undefined),
      };
      const persistence = await openAsyncAppPersistence({
        driver,
        connection: `${driver}://bridgekit:secret@db/bridgekit`,
        session,
      });

      await expect(persistence.sync.acquirePolling({
        pollingRunId: 'polling-remote-resume',
        system: {
          id: 'system-source',
          name: 'Source',
          connectionType: 'api',
        },
        entity: {
          id: 'entity-profile',
          name: 'Profile',
          schema: {},
        },
        syncRunId: 'sync-remote-resume',
        failureName: 'Remote polling failed',
        emptySnapshotMessage: 'Remote polling snapshot is empty',
        loadRecords: async () => [],
        loadPage: async (checkpoint) => {
          observedCheckpoints.push(checkpoint);
          if (
            typeof checkpoint === 'object' &&
            checkpoint !== null &&
            'afterId' in checkpoint &&
            checkpoint.afterId === 1
          ) {
            return {
              records: [{
                id: 'record-2',
                externalId: '2',
                identifier: null,
                mappingExternalIdAliases: ['2'],
                identityProjection: {},
                transferProjection: {},
                sourceRepresentation: {},
                observationMetadata: {},
              }],
              nextCheckpoint: { afterId: 2 },
            };
          }
          return {
            records: [],
            diagnostics: {
              classification: 'retryable',
              reason: 'retry from staged checkpoint',
            },
          };
        },
      })).rejects.toThrow('retry from staged checkpoint');

      expect(observedCheckpoints).toEqual([
        { afterId: 1 },
        { afterId: 2 },
      ]);
      expect(execute.mock.calls.some(([sql]) =>
        String(sql).includes('INSERT INTO polling_pages')
      )).toBe(true);
      expect(execute.mock.calls.some(([sql]) =>
        String(sql).includes('UPDATE polling_runs') &&
        String(sql).includes('attempt_count = attempt_count + 1')
      )).toBe(true);
      await persistence.close();
    });
  },
);

describe.each(['mysql', 'mariadb'] as const)(
  '%s APP persistence contract',
  (driver) => {
    it('opens and migrates a fresh authoritative database', async () => {
      const execute = vi.fn<
        AsyncAppPersistenceSession['execute']
      >(async (sql) => ({
        rows: mysqlRows(sql),
        affectedRows: 0,
      }));
      const session: AsyncAppPersistenceSession = {
        dialect: driver,
        execute,
        transaction: async (operation) => operation(session),
        health: async () => ({ dialect: driver, healthy: true }),
        close: vi.fn().mockResolvedValue(undefined),
      };

      const persistence = await openAsyncAppPersistence({
        driver,
        connection: `${driver}://bridgekit:secret@db/bridgekit`,
        session,
      });

      await expect(persistence.checkHealth()).resolves.toEqual({
        dialect: driver,
        healthy: true,
      });
      const statements = execute.mock.calls.map(([sql]) => String(sql));
      expect(statements.some((sql) => sql.includes('GET_LOCK'))).toBe(true);
      expect(statements.some((sql) =>
        /CREATE TABLE IF NOT EXISTS _schema_version/u.test(sql),
      )).toBe(true);
      expect(statements.some((sql) =>
        /INSERT INTO _schema_version/u.test(sql),
      )).toBe(true);
      await persistence.close();
    });

    it('persists and claims dependency-constrained Actions', async () => {
      const execute = vi.fn<
        AsyncAppPersistenceSession['execute']
      >(async (sql) => {
        const statement = String(sql);
        if (
          statement.includes('FOR UPDATE') &&
          statement.includes('FROM actions')
        ) {
          return {
            rows: [{
              id: 'action-1',
              transaction_id: 'trigger-1',
              status: 'PENDING',
              dependency_action_indexes: '[0]',
              delivery_started_at: null,
              updated_at: '2026-01-01T00:00:00.000Z',
              created_at: '2026-01-01T00:00:00.000Z',
            }],
            affectedRows: 0,
          };
        }
        if (statement.includes('SELECT action_index, status')) {
          return {
            rows: [{ action_index: 0, status: 'SUCCESS' }],
            affectedRows: 0,
          };
        }
        if (
          statement.includes('SELECT id') &&
          statement.includes('FROM actions')
        ) {
          return { rows: [{ id: 'action-1' }], affectedRows: 0 };
        }
        return {
          rows: mysqlRows(sql),
          affectedRows: statement.trimStart().startsWith('UPDATE') ? 1 : 0,
        };
      });
      const session: AsyncAppPersistenceSession = {
        dialect: driver,
        execute,
        transaction: async (operation) => operation(session),
        health: async () => ({ dialect: driver, healthy: true }),
        close: vi.fn().mockResolvedValue(undefined),
      };
      const persistence = await openAsyncAppPersistence({
        driver,
        connection: `${driver}://bridgekit:secret@db/bridgekit`,
        session,
      });

      await expect(persistence.tar.logAction(
        'trigger-1',
        1,
        'destination',
        { record: 1 },
        'fixture.operation',
        undefined,
        undefined,
        [0],
      )).resolves.toBe('action-1');
      await expect(persistence.tar.claimAction(
        'action-1',
        '2026-01-01T00:00:00.000Z',
      )).resolves.toBe(true);
      await persistence.close();
    });

    it('records Client migration history in the same lock scope', async () => {
      const execute = vi.fn<
        AsyncAppPersistenceSession['execute']
      >(async (sql) => ({
        rows: mysqlRows(sql),
        affectedRows: 0,
      }));
      const session: AsyncAppPersistenceSession = {
        dialect: driver,
        execute,
        transaction: async (operation) => operation(session),
        health: async () => ({ dialect: driver, healthy: true }),
        close: vi.fn().mockResolvedValue(undefined),
      };
      const entityPersistence = createAsyncEntityPersistenceContribution({
        migrations: [{
          name: 'fixture-client-schema',
          version: 1,
          apply: (database) => database.execute(`
            CREATE TABLE client_records (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              projection JSON
            )
          `),
        }],
      });

      const persistence = await openAsyncAppPersistence({
        driver,
        connection: `${driver}://bridgekit:secret@db/bridgekit`,
        session,
        entityPersistence,
      });

      const statements = execute.mock.calls.map(([sql]) => String(sql));
      const lockIndex = statements.findIndex((sql) =>
        sql.includes('GET_LOCK'),
      );
      const clientMigrationIndex = statements.findIndex((sql) =>
        sql.includes('CREATE TABLE client_records'),
      );
      expect(lockIndex).toBeGreaterThanOrEqual(0);
      expect(clientMigrationIndex).toBeGreaterThan(lockIndex);
      expect(statements.some((sql) =>
        sql.includes('INSERT INTO _entity_schema_version (name, version)'),
      )).toBe(true);
      await persistence.close();
    });

    it('releases the migration lock when a Client step fails', async () => {
      const execute = vi.fn<
        AsyncAppPersistenceSession['execute']
      >(async (sql) => ({
        rows: mysqlRows(sql),
        affectedRows: 0,
      }));
      const session: AsyncAppPersistenceSession = {
        dialect: driver,
        execute,
        transaction: async (operation) => operation(session),
        health: async () => ({ dialect: driver, healthy: true }),
        close: vi.fn().mockResolvedValue(undefined),
      };

      await expect(openAsyncAppPersistence({
        driver,
        connection: `${driver}://bridgekit:secret@db/bridgekit`,
        session,
        entityPersistence: createAsyncEntityPersistenceContribution({
          migrations: [{
            name: 'failing-client-migration',
            apply: async () => {
              throw new Error('fixture Client migration failure');
            },
          }],
        }),
      })).rejects.toThrow('fixture Client migration failure');

      const statements = execute.mock.calls.map(([sql]) => String(sql));
      expect(statements.some((sql) => sql.includes('GET_LOCK'))).toBe(true);
      expect(statements.some((sql) => sql.includes('RELEASE_LOCK'))).toBe(true);
      expect(session.close).toHaveBeenCalledOnce();
    });

    it('opens read-only inspection without migrations or writes', async () => {
      const execute = vi.fn<
        AsyncAppPersistenceSession['execute']
      >(async (sql) => ({
        rows: String(sql).includes('SELECT * FROM sync_schedules')
          ? [{
              process_name: 'fixture',
              source_system: 'source',
              event_type: 'event',
              bootstrap_policy: 'none',
              recurrence: '{"type":"interval","seconds":60}',
              time_zone: 'UTC',
              enabled: 1,
              next_due_at: '2026-01-01 00:01:00.000000',
              last_occurrence_at: null,
              active_run_id: null,
              revision: 0,
            }]
          : [],
        affectedRows: 0,
      }));
      const session: AsyncAppPersistenceSession = {
        dialect: driver,
        execute,
        transaction: async (operation) => operation(session),
        health: async () => ({ dialect: driver, healthy: true }),
        close: vi.fn().mockResolvedValue(undefined),
      };
      const readonlyTransaction = vi.fn<
        NonNullable<AsyncAppPersistenceSession['readonlyTransaction']>
      >(async (operation) => operation(session));
      session.readonlyTransaction = readonlyTransaction;

      const inspection = await openReadOnlySyncBootstrapInspection({
        driver,
        connection: `${driver}://bridgekit:secret@db/bridgekit`,
        session,
      });

      await expect(inspection.inspectSyncSchedule({
        processName: 'fixture',
      })).resolves.toMatchObject({
        processName: 'fixture',
      });
      await expect(Promise.resolve(inspection.enableSyncSchedule({
        processName: 'fixture',
        expectedRevision: 'expected',
      }))).rejects.toThrow(
        'Read-only APP Database inspection cannot mutate state',
      );
      const statements = execute.mock.calls.map(([sql]) => String(sql));
      expect(statements.some((sql) =>
        sql.includes('CREATE TABLE') ||
        sql.includes('GET_LOCK'),
      )).toBe(false);
      expect(readonlyTransaction.mock.calls.length).toBeGreaterThanOrEqual(2);
      await inspection.close();
    });

    it('rejects a stale fenced Sync lease operation', async () => {
      const execute = vi.fn<
        AsyncAppPersistenceSession['execute']
      >(async (sql) => {
        const statement = String(sql);
        const migrationRows = mysqlRows(sql);
        if (migrationRows.length > 0) {
          return { rows: migrationRows, affectedRows: 0 };
        }
        if (statement.includes(
          'SELECT phase, lease_owner, lease_expires_at',
        )) {
          return {
            rows: [{
              phase: 'POLLING',
              lease_owner: 'worker-new',
              lease_expires_at: '2026-01-01 00:00:00.000000',
            }],
            affectedRows: 0,
          };
        }
        return { rows: [], affectedRows: 1 };
      });
      const session: AsyncAppPersistenceSession = {
        dialect: driver,
        execute,
        transaction: async (operation) => operation(session),
        health: async () => ({ dialect: driver, healthy: true }),
        close: vi.fn().mockResolvedValue(undefined),
      };
      const persistence = await openAsyncAppPersistence({
        driver,
        connection: `${driver}://bridgekit:secret@db/bridgekit`,
        session,
      });

      await expect(persistence.sync.advanceSyncProcess({
        syncRunId: 'sync-run-1',
        leaseOwner: 'worker-old',
        leaseFenceAt: '2026-01-01T00:00:01.000Z',
        phase: 'RECONCILING',
        pollingRunId: 'poll-1',
      })).rejects.toMatchObject({ code: 'LEASE_LOST' });
      await persistence.close();
    });

    it('normalizes MySQL values and case-sensitive identifiers', async () => {
      const execute = vi.fn<
        AsyncAppPersistenceSession['execute']
      >(async (sql) => ({
        rows: mysqlRows(sql),
        affectedRows: String(sql).trimStart().startsWith('UPDATE') ? 1 : 0,
      }));
      const session: AsyncAppPersistenceSession = {
        dialect: driver,
        execute,
        transaction: async (operation) => operation(session),
        health: async () => ({ dialect: driver, healthy: true }),
        close: vi.fn().mockResolvedValue(undefined),
      };
      const persistence = await openAsyncAppPersistence({
        driver,
        connection: `${driver}://bridgekit:secret@db/bridgekit`,
        session,
      });

      const outcome = {
        actionId: 'action-1',
        transactionId: 'trigger-1',
        actionIndex: 0,
        attemptNumber: 1,
        phase: 'DELIVERY',
        status: 'RETRY_PENDING',
        ambiguous: true,
        httpStatus: 503,
        responsePayload: { retry: true },
        message: 'retry',
        nextActionStatus: 'PENDING',
        deliveryCompleted: {
          at: '2026-01-01T00:00:00.123Z',
          httpStatus: 503,
          responsePayload: { retry: true },
        },
      } as const;
      await persistence.tar.recordDeliveryAttempt(outcome);
      await persistence.tar.updateActionFromOutcome(outcome);
      await getAsyncEngineIdentityState(persistence).resolveCanonicalIdentity({
        entityId: 'entity-profile',
        systemId: 'system-source',
        externalId: 'External-ABC',
      });

      const attempt = execute.mock.calls.find(([sql]) =>
        String(sql).includes('INSERT INTO action_delivery_attempts'),
      );
      expect(attempt?.[1]?.[5]).toBe(1);
      const actionUpdate = execute.mock.calls.find(([sql]) =>
        String(sql).includes('delivery_completed_at = COALESCE'),
      );
      expect(actionUpdate?.[1]?.[2]).toBe(
        '2026-01-01 00:00:00.123000',
      );
      const identityLookup = execute.mock.calls.find(([sql]) =>
        String(sql).includes(
          'SELECT internal_id, system_id, external_id, state',
        ),
      );
      expect(identityLookup?.[1]).toEqual([
        'entity-profile',
        'External-ABC',
      ]);
      const schema = execute.mock.calls.map(([sql]) => String(sql)).join('\n');
      expect(schema).toContain('source_id VARCHAR(128) BINARY');
      expect(schema).toContain(
        'external_id VARCHAR(128) BINARY',
      );
      await persistence.close();
    });


  },
);

describe('PostgreSQL APP persistence contract', () => {
  it('opens and migrates a fresh authoritative database', async () => {
    const execute = vi.fn<
      AsyncAppPersistenceSession['execute']
    >(async (sql) => ({
      rows: postgresRows(sql),
      affectedRows: 0,
    }));
    const session: AsyncAppPersistenceSession = {
      dialect: 'postgres',
      execute,
      transaction: async (operation) => operation(session),
      health: async () => ({ dialect: 'postgres', healthy: true }),
      close: vi.fn().mockResolvedValue(undefined),
    };

    const persistence = await openAsyncAppPersistence({
      driver: 'postgres',
      connection: 'postgres://bridgekit:secret@db/bridgekit',
      session,
    });
    await expect(persistence.checkHealth()).resolves.toEqual({
      dialect: 'postgres',
      healthy: true,
    });
    const statements = execute.mock.calls.map(([sql]) => String(sql));
    expect(statements.join('\n')).toContain('pg_advisory_xact_lock');
    expect(statements.some((sql) =>
      /CREATE TABLE IF NOT EXISTS _schema_version/u.test(sql),
    )).toBe(true);
    expect(statements.some((sql) =>
      /INSERT INTO _schema_version/u.test(sql),
    )).toBe(true);
    await persistence.close();
  });

  it('persists independent TAR delivery state atomically', async () => {
    const execute = vi.fn<
      AsyncAppPersistenceSession['execute']
    >(async (sql) => {
      if (String(sql).includes('information_schema.tables')) {
        return {
          rows: postgresRows(sql),
          affectedRows: 0,
        };
      }
      const rows = postgresRows(sql);
      if (rows.length > 0) return { rows, affectedRows: 0 };
      if (String(sql).includes('RETURNING id')) {
        return { rows: [{ id: 'action-1' }], affectedRows: 1 };
      }
      if (
        String(sql).includes('SELECT status, http_status, response_payload') &&
        String(sql).includes('FROM results')
      ) {
        return {
          rows: [{
            status: 'RETRY_PENDING',
            http_status: 503,
            response_payload: '{"retry":true}',
          }],
          affectedRows: 0,
        };
      }
      return { rows: [], affectedRows: 1 };
    });
    const session: AsyncAppPersistenceSession = {
      dialect: 'postgres',
      execute,
      transaction: async (operation) => operation(session),
      health: async () => ({ dialect: 'postgres', healthy: true }),
      close: vi.fn().mockResolvedValue(undefined),
    };
    const persistence = await openAsyncAppPersistence({
      driver: 'postgres',
      connection: 'postgres://bridgekit:secret@db/bridgekit',
      session,
    });

    await expect(persistence.tar.logAction(
      'trigger-1',
      0,
      'destination',
      { record: 1 },
      'fixture.operation',
    )).resolves.toBe('action-1');
    await expect(persistence.tar.claimAction(
      'action-1',
      '2026-01-01T00:00:00.000Z',
    )).resolves.toBe(true);
    const outcome = {
      actionId: 'action-1',
      transactionId: 'trigger-1',
      actionIndex: 0,
      attemptNumber: 1,
      phase: 'DELIVERY',
      status: 'RETRY_PENDING',
      ambiguous: false,
      httpStatus: 503,
      responsePayload: { retry: true },
      message: 'retry',
      nextActionStatus: 'PENDING',
    } as const;
    await persistence.tar.recordDeliveryAttempt(outcome);
    await persistence.tar.logResult(
      outcome.transactionId,
      outcome.actionIndex,
      outcome.httpStatus,
      outcome.responsePayload,
      outcome.status,
      outcome.message,
    );
    await persistence.tar.updateActionFromOutcome(outcome);
    await expect(persistence.tar.loadResult(
      'trigger-1',
      0,
    )).resolves.toEqual({
      status: 'RETRY_PENDING',
      http_status: 503,
      response_payload: '{"retry":true}',
    });
    await persistence.close();
  });

  it('records Client migration history through the same transaction seam', async () => {
    const execute = vi.fn<
      AsyncAppPersistenceSession['execute']
    >(async (sql) => ({
      rows: postgresRows(sql),
      affectedRows: 0,
    }));
    const session: AsyncAppPersistenceSession = {
      dialect: 'postgres',
      execute,
      transaction: async (operation) => operation(session),
      health: async () => ({ dialect: 'postgres', healthy: true }),
      close: vi.fn().mockResolvedValue(undefined),
    };
    const entityPersistence = createAsyncEntityPersistenceContribution({
      migrations: [{
        name: 'fixture-client-schema',
        version: 1,
        apply: (database) => database.execute(`
          CREATE TABLE client_records (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            projection JSON
          )
        `),
      }],
    });

    const persistence = await openAsyncAppPersistence({
      driver: 'postgres',
      connection: 'postgres://bridgekit:secret@db/bridgekit',
      session,
      entityPersistence,
    });

    const statements = execute.mock.calls.map(([sql]) => String(sql));
    const advisoryLockIndex = statements.findIndex((sql) =>
      sql.includes('pg_advisory_xact_lock'),
    );
    const clientMigrationIndex = statements.findIndex((sql) =>
      sql.includes('CREATE TABLE client_records'),
    );
    expect(advisoryLockIndex).toBeGreaterThanOrEqual(0);
    expect(clientMigrationIndex).toBeGreaterThan(advisoryLockIndex);
    expect(statements.some((sql) =>
      sql.includes('INSERT INTO _entity_schema_version (name, version)'),
    )).toBe(true);
    await persistence.close();
  });

  it('opens read-only inspection without migrations and rejects mutation', async () => {
    const execute = vi.fn<
      AsyncAppPersistenceSession['execute']
    >(async (sql) => ({
      rows: String(sql).includes('SELECT * FROM sync_schedules')
        ? [{
            process_name: 'fixture',
            source_system: 'source',
            event_type: 'event',
            bootstrap_policy: 'none',
            recurrence: '{"type":"interval","seconds":60}',
            time_zone: 'UTC',
            enabled: 1,
            next_due_at: '2026-01-01T00:01:00.000Z',
            last_occurrence_at: null,
            active_run_id: null,
            revision: 0,
          }]
        : [],
      affectedRows: 0,
    }));
    const transaction = vi.fn<
      AsyncAppPersistenceSession['transaction']
    >(async (operation) => operation(session));
    const session: AsyncAppPersistenceSession = {
      dialect: 'postgres',
      execute,
      transaction,
      health: async () => ({ dialect: 'postgres', healthy: true }),
      close: vi.fn().mockResolvedValue(undefined),
    };
    const inspection = await openReadOnlySyncBootstrapInspection({
      driver: 'postgres',
      connection: 'postgres://bridgekit:secret@db/bridgekit',
      session,
    });

    await expect(inspection.inspectSyncSchedule({
      processName: 'fixture',
    })).resolves.toMatchObject({
      processName: 'fixture',
    });
    await expect(Promise.resolve(inspection.enableSyncSchedule({
      processName: 'fixture',
      expectedRevision: 'expected',
    }))).rejects.toThrow(
      'Read-only APP Database inspection cannot mutate state',
    );
    const statements = execute.mock.calls.map(([sql]) => String(sql));
    expect(statements.some((sql) =>
      sql.includes('CREATE TABLE') || sql.includes('pg_advisory_xact_lock'),
    )).toBe(false);
    expect(transaction.mock.calls.length).toBeGreaterThanOrEqual(2);
    await inspection.close();
  });

  it('rejects a stale fenced Sync lease operation', async () => {
    const execute = vi.fn<
      AsyncAppPersistenceSession['execute']
    >(async (sql) => {
      const statement = String(sql);
      const migrationRows = postgresRows(sql);
      if (migrationRows.length > 0) {
        return { rows: migrationRows, affectedRows: 0 };
      }
      if (statement.includes(
        'SELECT phase, lease_owner, lease_expires_at',
      )) {
        return {
          rows: [{
            phase: 'POLLING',
            lease_owner: 'worker-new',
            lease_expires_at: '2026-01-01T00:00:00.000Z',
          }],
          affectedRows: 0,
        };
      }
      return { rows: [], affectedRows: 1 };
    });
    const session: AsyncAppPersistenceSession = {
      dialect: 'postgres',
      execute,
      transaction: async (operation) => operation(session),
      health: async () => ({ dialect: 'postgres', healthy: true }),
      close: vi.fn().mockResolvedValue(undefined),
    };
    const persistence = await openAsyncAppPersistence({
      driver: 'postgres',
      connection: 'postgres://bridgekit:secret@db/bridgekit',
      session,
    });

    await expect(persistence.sync.advanceSyncProcess({
      syncRunId: 'sync-run-1',
      leaseOwner: 'worker-old',
      leaseFenceAt: '2026-01-01T00:00:01.000Z',
      phase: 'RECONCILING',
      pollingRunId: 'poll-1',
    })).rejects.toMatchObject({ code: 'LEASE_LOST' });
    await persistence.close();
  });

  it('rolls back Engine and Client migrations when a Client step fails', async () => {
    let committed = false;
    let rolledBack = false;
    const execute = vi.fn<
      AsyncAppPersistenceSession['execute']
    >(async (sql) => ({
      rows: postgresRows(sql),
      affectedRows: 0,
    }));
    const session: AsyncAppPersistenceSession = {
      dialect: 'postgres',
      execute,
      transaction: async (operation) => {
        try {
          const result = await operation(session);
          committed = true;
          return result;
        } catch (error) {
          rolledBack = true;
          throw error;
        }
      },
      health: async () => ({ dialect: 'postgres', healthy: true }),
      close: vi.fn().mockResolvedValue(undefined),
    };

    await expect(openAsyncAppPersistence({
      driver: 'postgres',
      connection: 'postgres://bridgekit:secret@db/bridgekit',
      session,
      entityPersistence: createAsyncEntityPersistenceContribution({
        migrations: [{
          name: 'failing-client-migration',
          apply: async () => {
            throw new Error('fixture Client migration failure');
          },
        }],
      }),
    })).rejects.toThrow('fixture Client migration failure');

    expect(committed).toBe(false);
    expect(rolledBack).toBe(true);
    expect(session.close).toHaveBeenCalledOnce();
  });

});

describe.each(liveAppDatabaseCases())(
  '$driver live APP persistence contract',
  (testCase) => {
    it('supports install, upgrades, TAR, transactions, and cleanup',
      async () => {
        const suffix = randomUUID().replaceAll('-', '');
        const tableName = `matrix_contract_${suffix}`;
        const firstMigration = `matrix-contract-create-${suffix}`;
        const secondMigration = `matrix-contract-upgrade-${suffix}`;
        const triggerId = `matrix-trigger-${suffix}`;
        const sourceId = `matrix-source-${suffix}`;
        const entityId = `matrix-entity-${suffix}`;
        const sourceSystemId = `system-matrix-source-${suffix}`;
        const expiredPollingRunId = `matrix-poll-expired-${suffix}`;
        const latestPollingRunId = `matrix-poll-latest-${suffix}`;
        const readOnlyProcessName = `matrix-readonly-${suffix}`;
        const contribution = createAsyncEntityPersistenceContribution({
          migrations: [{
            name: firstMigration,
            apply: async (database) => {
              await database.execute(`
                CREATE TABLE ${tableName} (
                  id VARCHAR(64) PRIMARY KEY,
                  payload JSON,
                  recorded_at TIMESTAMP NOT NULL
                )
              `);
              await database.execute(`
                CREATE TABLE desired_projections (
                  entity_id VARCHAR(64) NOT NULL,
                  internal_id VARCHAR(64) NOT NULL,
                  target_system_id VARCHAR(64) NOT NULL,
                  delivered_projection JSON,
                  delivered_at TIMESTAMP,
                  updated_at TIMESTAMP,
                  polling_run_id VARCHAR(128),
                  PRIMARY KEY (
                    entity_id,
                    internal_id,
                    target_system_id
                  )
                )
              `);
            },
          }],
        });
        const upgradedContribution =
          createAsyncEntityPersistenceContribution({
            migrations: [
              {
                name: firstMigration,
                apply: async () => undefined,
              },
              {
                name: secondMigration,
                apply: (database) => database.execute(
                  `ALTER TABLE ${tableName} ADD COLUMN label VARCHAR(64)`,
                ),
              },
            ],
          });
        let persistence = await openTestAppPersistence(testCase, {
          entityPersistence: contribution,
        });

        try {
          await expect(persistence.checkHealth()).resolves.toEqual({
            dialect: testCase.driver,
            healthy: true,
          });
          await persistence.execute(
            `INSERT INTO ${tableName} (id, payload, recorded_at)
             VALUES (?, ?, ?)`,
            ['transaction-row', { phase: 'install' }, new Date(
              '2026-02-03T04:05:06.000Z',
            )],
          );
          await expect(persistence.transaction(async (transaction) => {
            await transaction.execute(
              `INSERT INTO ${tableName} (id, payload, recorded_at)
               VALUES (?, ?, ?)`,
              ['rolled-back', { phase: 'transaction' }, new Date(
                '2026-02-03T04:06:06.000Z',
              )],
            );
            throw new Error('roll back matrix fixture');
          })).rejects.toThrow('roll back matrix fixture');

          await persistence.execute(`
            INSERT INTO entities (id, name, zod_schema)
            VALUES (?, ?, ?)
          `, [entityId, entityId, '{}']);
          await persistence.execute(`
            INSERT INTO systems (id, name, type)
            VALUES (?, ?, ?)
          `, [
            sourceSystemId,
            sourceSystemId,
            'database',
          ]);
          await persistence.tar.logTrigger(
            triggerId,
            'matrix-source',
            'matrix.event',
            sourceId,
            { phase: 'trigger' },
          );
          const triggerClaims = await Promise.all([
            persistence.tar.claimTrigger(triggerId),
            persistence.tar.claimTrigger(triggerId),
          ]);
          expect(triggerClaims.filter(Boolean)).toHaveLength(1);
          const pendingTriggers = await persistence.tar.listPendingTriggers(
            '2100-01-01T00:00:00.000Z',
            1000,
          );
          expect(pendingTriggers).toContainEqual(expect.objectContaining({
            id: triggerId,
            raw_payload: '{"phase":"trigger"}',
            processing_attempts: 1,
          }));
          const actionId = await persistence.tar.logAction(
            triggerId,
            0,
            'matrix-destination',
            { phase: 'action' },
            'matrix.operation',
          );
          await expect(persistence.tar.logAction(
            triggerId,
            0,
            'matrix-destination',
            { phase: 'action' },
            'matrix.operation',
          )).resolves.toBe(actionId);
          const pendingActions = await persistence.tar.listPendingActions(
            '2000-01-01T00:00:00.000Z',
            1000,
          );
          expect(pendingActions).toContainEqual(expect.objectContaining({
            id: actionId,
            transformed_payload: '{"phase":"action"}',
            status: 'PENDING',
          }));
          const claims = await Promise.all([
            persistence.tar.claimAction(actionId),
            persistence.tar.claimAction(actionId),
          ]);
          expect(claims.filter(Boolean)).toHaveLength(1);
          const retryOutcome = {
            actionId,
            transactionId: triggerId,
            actionIndex: 0,
            attemptNumber: 1,
            phase: 'DELIVERY',
            status: 'RETRY_PENDING',
            ambiguous: true,
            httpStatus: 503,
            responsePayload: { phase: 'retry' },
            message: 'retry',
            nextActionStatus: 'PENDING',
          } as const;
          await persistence.tar.recordDeliveryAttempt(retryOutcome);
          await persistence.tar.logResult(
            retryOutcome.transactionId,
            retryOutcome.actionIndex,
            retryOutcome.httpStatus,
            retryOutcome.responsePayload,
            retryOutcome.status,
            retryOutcome.message,
          );
          await persistence.tar.updateActionFromOutcome(retryOutcome);
          await expect(persistence.tar.loadAction(actionId))
            .resolves.toMatchObject({
              id: actionId,
              status: 'PENDING',
              transformed_payload: '{"phase":"action"}',
              delivery_attempts: 1,
            });
          await expect(persistence.tar.claimAction(actionId))
            .resolves.toBe(true);
          const successOutcome = {
            actionId,
            transactionId: triggerId,
            actionIndex: 0,
            attemptNumber: 2,
            phase: 'DELIVERY',
            status: 'SUCCESS',
            ambiguous: false,
            httpStatus: 200,
            responsePayload: { phase: 'result' },
            message: 'delivered',
            nextActionStatus: 'SUCCESS',
            deliveryCompleted: {
              at: '2026-02-03T04:05:06.123Z',
              httpStatus: 200,
              responsePayload: { phase: 'result' },
            },
          } as const;
          await persistence.tar.recordDeliveryAttempt(successOutcome);
          await persistence.tar.logResult(
            successOutcome.transactionId,
            successOutcome.actionIndex,
            successOutcome.httpStatus,
            successOutcome.responsePayload,
            successOutcome.status,
            successOutcome.message,
          );
          await persistence.tar.updateActionFromOutcome(successOutcome);
          await expect(persistence.tar.loadResult(triggerId, 0))
            .resolves.toMatchObject({
              status: 'SUCCESS',
              http_status: 200,
              response_payload: '{"phase":"result"}',
            });

          await persistence.execute(`
            INSERT INTO polling_runs (
              id, system_id, entity_id, started_at, completed_at, status
            ) VALUES (?, ?, ?, ?, ?, 'FAILED')
          `, [
            expiredPollingRunId,
            sourceSystemId,
            entityId,
            '2000-01-01T00:00:00.000Z',
            '2000-01-01T00:01:00.000Z',
          ]);
          await persistence.execute(`
            INSERT INTO polling_runs (
              id, system_id, entity_id, started_at, completed_at, status
            ) VALUES (?, ?, ?, ?, ?, 'SUCCESS')
          `, [
            latestPollingRunId,
            sourceSystemId,
            entityId,
            new Date(),
            new Date(),
          ]);
          const cleanup = await getAsyncEngineRetention(persistence).cleanup({
            tarRetentionDays: 30,
            syncRetentionDays: 30,
          });
          expect(cleanup.syncRecordsDeleted).toBeGreaterThanOrEqual(1);
          await expect(persistence.execute<{ id: string }>(
            'SELECT id FROM polling_runs WHERE id = ?',
            [expiredPollingRunId],
          )).resolves.toMatchObject({ rows: [] });

          await persistence.execute(
            'UPDATE triggers SET created_at = ? WHERE id = ?',
            ['2000-01-01T00:00:00.000Z', triggerId],
          );
          await persistence.close();
          persistence = await openTestAppPersistence(testCase, {
            entityPersistence: upgradedContribution,
          });

          const migrated = await persistence.execute<{
            id: string;
            payload: { phase: string };
            recorded_at: string;
            label: string | null;
          }>(
            `SELECT id, payload, recorded_at, label
             FROM ${tableName}
             ORDER BY id`,
          );
          expect(migrated.rows).toEqual([{
            id: 'transaction-row',
            payload: { phase: 'install' },
            recorded_at: '2026-02-03T04:05:06.000Z',
            label: null,
          }]);
          await expect(getAsyncEngineRetention(persistence).cleanup({
            tarRetentionDays: 30,
            syncRetentionDays: 30,
          })).resolves.toMatchObject({ tarRecordsDeleted: 1 });
          await persistence.execute(`
            INSERT INTO sync_schedules (
              process_name, source_system, event_type, recurrence,
              time_zone, next_due_at
            ) VALUES (?, ?, ?, ?, ?, ?)
          `, [
            readOnlyProcessName,
            'matrix-source',
            'matrix.event',
            '{"type":"interval","seconds":60}',
            'UTC',
            new Date(),
          ]);
          const inspection = await openTestReadOnlySyncPersistence(testCase);
          try {
            await expect(inspection.enableSyncSchedule({
              processName: readOnlyProcessName,
              expectedRevision: 'expected',
            })).rejects.toThrow(
              'Read-only APP Database inspection cannot mutate state',
            );
          } finally {
            await inspection.close();
          }
        } finally {
          if (persistence.open) {
            await persistence.execute(`DROP TABLE IF EXISTS ${tableName}`);
            await persistence.execute(
              'DROP TABLE IF EXISTS desired_projections',
            );
            await persistence.execute(`
              DELETE FROM _entity_schema_version
              WHERE name IN (?, ?)
            `, [firstMigration, secondMigration]);
            await persistence.execute(
              'DELETE FROM dedup_cache WHERE source_system = ?',
              ['Matrix-System'],
            );
            await persistence.execute(`
              DELETE FROM polling_runs
              WHERE id IN (?, ?)
            `, [expiredPollingRunId, latestPollingRunId]);
            await persistence.execute(
              'DELETE FROM sync_schedules WHERE process_name = ?',
              [readOnlyProcessName],
            );
            await persistence.execute(
              'DELETE FROM mappings WHERE entity_id = ?',
              [entityId],
            );
            await persistence.execute(
              'DELETE FROM systems WHERE id = ?',
              [sourceSystemId],
            );
            await persistence.execute(
              'DELETE FROM entities WHERE id = ?',
              [entityId],
            );
            await persistence.close();
          }
        }
      });
  },
);

function createFakePostgresSession(): AsyncAppPersistenceSession {
  return createFakeRemoteSession('postgres');
}

function createFakeRemoteSession(
  dialect: 'postgres' | 'mysql' | 'mariadb',
): AsyncAppPersistenceSession {
  const execute = vi.fn<AsyncAppPersistenceSession['execute']>(
    async (sql) => ({
      rows: dialect === 'postgres' ? postgresRows(sql) : mysqlRows(sql),
      affectedRows: 0,
    }),
  );
  const session: AsyncAppPersistenceSession = {
    dialect,
    execute,
    transaction: async (operation) => operation(session),
    health: async () => ({ dialect, healthy: true }),
    close: vi.fn().mockResolvedValue(undefined),
  };
  return session;
}
