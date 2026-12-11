// SPDX-License-Identifier: Apache-2.0
/**
 * Database migrations test suite
 * 
 * Tests that verify SQLite schema matches ADR-0002 design:
 * - triggers table with correct columns and indexes
 * - dedup_cache table with correct columns and indexes
 * - Migrations can be run and are idempotent
 * - Tables are queryable after migration
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import path from 'path';
import { fileURLToPath } from 'url';
import fs from 'fs';
import { createDatabaseAdapter } from '@niceandjunky/bridgekit-baseline';
import {
  createAsyncAppPersistence,
  initializeAppPersistence,
  initializeDatabase as initializeDatabaseWithContribution,
} from '../../src/persistence/database.js';
import { addTriggerProcessingClaim } from '../../src/persistence/migrations/011_trigger_processing_claim.js';
import { separateProcessingAndDelivery } from '../../src/persistence/migrations/013_separate_processing_and_delivery.js';
import { migratePollAndSync } from '../../src/persistence/migrations/014_poll_and_sync.js';
import Database from 'better-sqlite3';
import {
  fixtureProfileEntity as profileEntityDefinition,
  fixtureIdentityEntity as identityEntityDefinition,
  getFixtureRegistry,
} from '../support/fixture-contracts.js';
import {
  createAsyncEntityPersistenceContribution,
  createEntityPersistenceContribution,
  mergeEntityPersistenceContributions,
  runEntityPersistenceMigrations,
} from '../../src/contracts/entity-persistence.js';
import {
  fixtureEntityPersistence,
} from '../support/fixture-persistence.js';
import { TARLogger } from '../../src/webhooks/tar-logger.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const testDbPath = path.join(__dirname, '../../../../.test-data/test-app.db');

function initializeDatabase(
  dbPath?: string,
  contractRegistry = getFixtureRegistry(),
  entityPersistence = fixtureEntityPersistence,
) {
  const database = initializeDatabaseWithContribution(
    dbPath,
    contractRegistry,
    entityPersistence,
  );
  runEntityPersistenceMigrations(
    database,
    entityPersistence,
    contractRegistry,
  );
  return database;
}

describe('Database Migrations', () => {
  beforeEach(() => {
    // Create test data directory if it doesn't exist
    const testDataDir = path.dirname(testDbPath);
    if (!fs.existsSync(testDataDir)) {
      fs.mkdirSync(testDataDir, { recursive: true });
    }
    // Clean up any existing test database
    if (fs.existsSync(testDbPath)) {
      fs.unlinkSync(testDbPath);
    }
  });

  afterEach(() => {
    // Clean up test database
    if (fs.existsSync(testDbPath)) {
      fs.unlinkSync(testDbPath);
    }
  });

  describe('APP persistence driver selection', () => {
    it('requires async persistence to open a remote Current Connection Type', () => {
      const nonSqlitePath = path.join(
        path.dirname(testDbPath),
        'planned-postgres.db',
      );

      expect(() => initializeAppPersistence({
        driver: 'postgres',
        connection: nonSqlitePath,
      })).toThrow(
        'APP Database Connection Type postgres is Current, but ' +
          'synchronous initialization supports only sqlite',
      );
      expect(fs.existsSync(nonSqlitePath)).toBe(false);
    });

    it('initializes and exposes the selected SQLite persistence driver', () => {
      const persistence = initializeAppPersistence({
        driver: 'sqlite',
        connection: testDbPath,
      });

      expect(persistence.driver).toBe('sqlite');
      expect(() => persistence.checkHealth()).not.toThrow();
      persistence.close();
    });

    it('exposes the selected SQLite lifecycle through an async session', async () => {
      const persistence = initializeDatabase(testDbPath);
      const session = await createDatabaseAdapter({
        type: 'sqlite',
        connectionString: testDbPath,
      });
      const asyncPersistence = createAsyncAppPersistence(
        session,
        persistence,
      );

      await asyncPersistence.tar.logTrigger(
        'async-trigger',
        'fixture-source',
        'created',
        'async-source-1',
        { source: 'async' },
      );
      await asyncPersistence.migrate(
        createAsyncEntityPersistenceContribution({
          migrations: [{
            name: 'async-session-migration',
            apply: async (database) => {
              await database.execute(
                'CREATE TABLE async_session_records (id INTEGER PRIMARY KEY)',
              );
            },
          }],
        }),
      );
      await expect(asyncPersistence.transaction(async (transaction) => {
        await transaction.execute(
          'INSERT INTO async_session_records (id) VALUES (?)',
          [1],
        );
        await transaction.tar.logTrigger(
          'transaction-trigger',
          'fixture-source',
          'created',
          'transaction-source-1',
          { source: 'transaction' },
        );
      })).resolves.toBeUndefined();
      let releaseTransaction = (): void => {};
      let markTransactionStarted = (): void => {};
      const transactionStarted = new Promise<void>((resolve) => {
        markTransactionStarted = resolve;
      });
      const transactionGate = new Promise<void>((resolve) => {
        releaseTransaction = resolve;
      });
      const activeTransaction = asyncPersistence.transaction(
        async (transaction) => {
          await transaction.execute(
            'INSERT INTO async_session_records (id) VALUES (?)',
            [2],
          );
          markTransactionStarted();
          await transactionGate;
        },
      );
      await transactionStarted;
      const queuedTransaction = asyncPersistence.transaction(
        (transaction) => transaction.execute(
          'INSERT INTO async_session_records (id) VALUES (?)',
          [3],
        ),
      );
      releaseTransaction();
      await expect(Promise.all([
        activeTransaction,
        queuedTransaction,
      ])).resolves.toHaveLength(2);
      await expect(session.execute(
        'SELECT id FROM async_session_records',
      )).resolves.toEqual({
        rows: [{ id: 1 }, { id: 2 }, { id: 3 }],
        affectedRows: 0,
      });

      await expect(asyncPersistence.checkHealth()).resolves.toEqual({
        dialect: 'sqlite',
        healthy: true,
      });
      expect(asyncPersistence.open).toBe(true);
      await asyncPersistence.close();
      expect(asyncPersistence.open).toBe(false);
      expect(persistence.open).toBe(false);
    });

    it('preserves representative TAR and mapping behavior in both forms', async () => {
      const asyncPath = path.join(
        path.dirname(testDbPath),
        'async-app-compatibility.db',
      );
      if (fs.existsSync(asyncPath)) fs.unlinkSync(asyncPath);
      const synchronous = initializeDatabase(testDbPath);
      const compatibilityPersistence = initializeDatabase(asyncPath);
      const session = await createDatabaseAdapter({
        type: 'sqlite',
        connectionString: asyncPath,
      });
      const asynchronous = createAsyncAppPersistence(
        session,
        compatibilityPersistence,
      );

      try {
        for (const database of [synchronous, compatibilityPersistence]) {
          database.exec(`
            INSERT OR IGNORE INTO entities (id, name, zod_schema)
            VALUES ('entity-profile', 'Profile', '{}');
            INSERT OR IGNORE INTO systems (id, name, type, enabled)
            VALUES ('destination', 'Destination', 'fixture', 1);
          `);
        }

        synchronous.tar.logTrigger(
          'compatibility-trigger',
          'fixture-source',
          'created',
          'source-record-1',
          { normalized: true },
        );
        synchronous.replaceMapping(
          'entity-profile',
          'internal-record-1',
          'destination',
          'external-record-1',
        );
        await asynchronous.tar.logTrigger(
          'compatibility-trigger',
          'fixture-source',
          'created',
          'source-record-1',
          { normalized: true },
        );
        await asynchronous.replaceMapping(
          'entity-profile',
          'internal-record-1',
          'destination',
          'external-record-1',
        );

        const persisted = (database: typeof synchronous) => ({
          triggers: database.prepare(`
            SELECT id, source_system, event_type, source_id, raw_payload
            FROM triggers
          `).all(),
          mappings: database.prepare(`
            SELECT entity_id, internal_id, system_id, external_id, state
            FROM mappings
            ORDER BY id
          `).all(),
        });

        expect(persisted(compatibilityPersistence))
          .toEqual(persisted(synchronous));
      } finally {
        await asynchronous.close();
        synchronous.close();
        if (fs.existsSync(asyncPath)) fs.unlinkSync(asyncPath);
      }
    });
  });

  describe('Sync Bootstrap awaiting-start migration', () => {
    it('accepts waiting starts and preserves existing Bootstrap phases', () => {
      const current = initializeDatabase(testDbPath);
      current.close();
      const legacy = new Database(testDbPath);
      legacy.pragma('foreign_keys = OFF');
      legacy.exec(`
        CREATE TABLE sync_bootstrap_runs_legacy (
          id TEXT PRIMARY KEY,
          process_name TEXT NOT NULL,
          source_system_id TEXT NOT NULL,
          target_system_id TEXT NOT NULL,
          entity_id TEXT NOT NULL,
          sync_run_id TEXT NOT NULL,
          schedule_was_enabled INTEGER,
          source_polling_run_id TEXT,
          target_polling_run_id TEXT,
          status TEXT NOT NULL DEFAULT 'BOOTSTRAPPING',
          report JSON,
          error_message TEXT,
          started_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
          completed_at TIMESTAMP,
          activated_by TEXT,
          activation_reason TEXT,
          activated_source_polling_run_id TEXT,
          activated_target_polling_run_id TEXT,
          maximum_snapshot_age_ms INTEGER,
          activated_at TIMESTAMP,
          delivery_status TEXT NOT NULL DEFAULT 'PENDING',
          delivery_error TEXT,
          CHECK (
            status IN (
              'BOOTSTRAPPING',
              'AWAITING_REVIEW',
              'AWAITING_ACTIVATION',
              'SUCCESS',
              'FAILED'
            )
          ),
          CHECK (
            schedule_was_enabled IS NULL OR
            schedule_was_enabled IN (0, 1)
          )
        );
        INSERT INTO sync_bootstrap_runs_legacy (
          id, process_name, source_system_id, target_system_id, entity_id,
          sync_run_id, status
        ) VALUES
          ('run-bootstrapping', 'process-bootstrapping', 'source', 'target',
            'entity', 'sync-bootstrapping', 'BOOTSTRAPPING'),
          ('run-review', 'process-review', 'source', 'target', 'entity',
            'sync-review', 'AWAITING_REVIEW'),
          ('run-activation', 'process-activation', 'source', 'target',
            'entity', 'sync-activation', 'AWAITING_ACTIVATION'),
          ('run-success', 'process-success', 'source', 'target', 'entity',
            'sync-success', 'SUCCESS'),
          ('run-failed', 'process-failed', 'source', 'target', 'entity',
            'sync-failed', 'FAILED');
        DROP TABLE sync_bootstrap_runs;
        ALTER TABLE sync_bootstrap_runs_legacy
          RENAME TO sync_bootstrap_runs;
        DELETE FROM _schema_version WHERE version = 24;
      `);
      legacy.close();

      const migrated = initializeDatabase(testDbPath);

      expect(migrated.prepare(`
        SELECT id, status
        FROM sync_bootstrap_runs
        ORDER BY id
      `).all()).toEqual([
        { id: 'run-activation', status: 'AWAITING_ACTIVATION' },
        { id: 'run-bootstrapping', status: 'BOOTSTRAPPING' },
        { id: 'run-failed', status: 'FAILED' },
        { id: 'run-review', status: 'AWAITING_REVIEW' },
        { id: 'run-success', status: 'SUCCESS' },
      ]);
      expect(() => migrated.prepare(`
        INSERT INTO sync_bootstrap_runs (
          id, process_name, source_system_id, sync_run_id, status
        ) VALUES (?, ?, ?, ?, 'AWAITING_START')
      `).run('run-waiting', 'process-waiting', 'source', 'sync-waiting'))
        .not.toThrow();
      expect(migrated.pragma('foreign_key_check')).toEqual([]);
      migrated.close();
    });
  });

  describe('triggers table', () => {
    it('should create triggers table with correct columns', () => {
      const db = initializeDatabase(testDbPath);
      
      // Verify table exists
      const tables = db
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='triggers'")
        .all();
      expect(tables).toHaveLength(1);

      // Verify columns exist
      const columns = db.prepare('PRAGMA table_info(triggers)').all() as Array<{
        name: string;
        type: string;
        notnull: number;
        dflt_value: string | null;
        pk: number;
      }>;
      const columnNames = columns.map((col) => col.name);

      expect(columnNames).toContain('id');
      expect(columnNames).toContain('source_system');
      expect(columnNames).toContain('event_type');
      expect(columnNames).toContain('source_id');
      expect(columnNames).toContain('raw_payload');
      expect(columnNames).toContain('idempotency_key');
      expect(columnNames).toContain('created_at');
      expect(columnNames).toContain('status');
      expect(columnNames).not.toContain('logged_to_core_at');
      expect(columnNames).not.toContain('shipped_to_core_at');

      db.close();
    });

    it('should create correct indexes on triggers table', () => {
      const db = initializeDatabase(testDbPath);

      const indexes = db
        .prepare(
          "SELECT name, sql FROM sqlite_master WHERE type='index' AND tbl_name='triggers'"
        )
        .all() as Array<{ name: string; sql: string }>;
      const indexNames = indexes.map((idx) => idx.name);

      // Verify required indexes exist
      expect(indexNames).toContain('idx_triggers_source_created');
      expect(indexNames).toContain('idx_triggers_status');

      db.close();
    });

    it('should allow inserting and querying triggers', () => {
      const db = initializeDatabase(testDbPath);

      const transactionId = '123e4567-e89b-12d3-a456-426614174000';
      const insert = db.prepare(
        'INSERT INTO triggers (id, source_system, event_type, source_id, raw_payload, idempotency_key, status) VALUES (?, ?, ?, ?, ?, ?, ?)'
      );
      insert.run(
        transactionId,
        'origin',
        'record-created',
        'source-event-123',
        JSON.stringify({ name: 'John Doe' }),
        `${transactionId}#trigger`,
        'pending'
      );

      const result = db
        .prepare('SELECT * FROM triggers WHERE id = ?')
        .get(transactionId) as Record<string, unknown>;

      expect(result).toBeDefined();
      expect(result.id).toBe(transactionId);
      expect(result.source_system).toBe('origin');
      expect(result.event_type).toBe('record-created');
      expect(result.source_id).toBe('source-event-123');
      expect(result.status).toBe('pending');

      db.close();
    });

    it('should enforce primary key constraint on id', () => {
      const db = initializeDatabase(testDbPath);

      const transactionId = '223e4567-e89b-12d3-a456-426614174000';
      const insert = db.prepare(
        'INSERT INTO triggers (id, source_system, event_type, source_id, raw_payload, idempotency_key, status) VALUES (?, ?, ?, ?, ?, ?, ?)'
      );

      insert.run(
        transactionId,
        'origin',
        'record-created',
        'source-event-123',
        JSON.stringify({ name: 'John Doe' }),
        `${transactionId}#trigger`,
        'pending'
      );

      // Attempting to insert duplicate should fail
      expect(() => {
        insert.run(
          transactionId,
          'origin',
          'record-created',
          'source-event-456',
          JSON.stringify({ name: 'Jane Doe' }),
          `${transactionId}#trigger-2`,
          'pending'
        );
      }).toThrow();

      db.close();
    });

    it('should enforce unique constraint on idempotency_key', () => {
      const db = initializeDatabase(testDbPath);

      const insert = db.prepare(
        'INSERT INTO triggers (id, source_system, event_type, source_id, raw_payload, idempotency_key, status) VALUES (?, ?, ?, ?, ?, ?, ?)'
      );
      const idempotencyKey = 'some-idempotency-key#trigger';

      insert.run(
        '323e4567-e89b-12d3-a456-426614174000',
        'origin',
        'record-created',
        'source-event-123',
        JSON.stringify({ name: 'John Doe' }),
        idempotencyKey,
        'pending'
      );

      // Attempting to insert duplicate idempotency_key should fail
      expect(() => {
        insert.run(
          '423e4567-e89b-12d3-a456-426614174000',
          'origin',
          'record-created',
          'source-event-456',
          JSON.stringify({ name: 'Jane Doe' }),
          idempotencyKey,
          'pending'
        );
      }).toThrow();

      db.close();
    });
  });

  describe('dedup_cache table', () => {
    it('should create dedup_cache table with correct columns', () => {
      const db = initializeDatabase(testDbPath);

      // Verify table exists
      const tables = db
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='dedup_cache'")
        .all();
      expect(tables).toHaveLength(1);

      // Verify columns exist
      const columns = db.prepare('PRAGMA table_info(dedup_cache)').all() as Array<{
        name: string;
        type: string;
        notnull: number;
        dflt_value: string | null;
        pk: number;
      }>;
      const columnNames = columns.map((col) => col.name);

      expect(columnNames).toContain('source_system');
      expect(columnNames).toContain('source_id');
      expect(columnNames).toContain('seen_at');

      db.close();
    });

    it('should create correct indexes on dedup_cache table', () => {
      const db = initializeDatabase(testDbPath);

      const indexes = db
        .prepare(
          "SELECT name, sql FROM sqlite_master WHERE type='index' AND tbl_name='dedup_cache'"
        )
        .all() as Array<{ name: string; sql: string }>;
      const indexNames = indexes.map((idx) => idx.name);

      // Verify required index exists
      expect(indexNames).toContain('idx_dedup_cache_seen_at');

      db.close();
    });

    it('should allow inserting and querying dedup_cache', () => {
      const db = initializeDatabase(testDbPath);

      const insert = db.prepare(
        'INSERT INTO dedup_cache (source_system, source_id, seen_at) VALUES (?, ?, ?)'
      );
      insert.run('origin', 'source-event-123', new Date().toISOString());

      const result = db
        .prepare('SELECT * FROM dedup_cache WHERE source_system = ? AND source_id = ?')
        .get('origin', 'source-event-123') as Record<string, unknown>;

      expect(result).toBeDefined();
      expect(result.source_system).toBe('origin');
      expect(result.source_id).toBe('source-event-123');

      db.close();
    });

    it('should enforce primary key constraint on (source_system, source_id)', () => {
      const db = initializeDatabase(testDbPath);

      const insert = db.prepare(
        'INSERT INTO dedup_cache (source_system, source_id, seen_at) VALUES (?, ?, ?)'
      );
      const now = new Date().toISOString();

      insert.run('origin', 'source-event-123', now);

      // Attempting to insert duplicate (source_system, source_id) should fail
      expect(() => {
        insert.run('origin', 'source-event-123', now);
      }).toThrow();

      db.close();
    });
  });

  describe('idempotency', () => {
    it('should allow running migrations multiple times without errors', () => {
      const db1 = initializeDatabase(testDbPath);
      db1.close();

      // Run migrations again on the same database file
      const db2 = initializeDatabase(testDbPath);

      // Verify tables still exist and are queryable
      const triggers = db2
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='triggers'")
        .all();
      expect(triggers).toHaveLength(1);

      const dedupCache = db2
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='dedup_cache'")
        .all();
      expect(dedupCache).toHaveLength(1);

      const actions = db2
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='actions'")
        .all();
      expect(actions).toHaveLength(1);

      const results = db2
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='results'")
        .all();
      expect(results).toHaveLength(1);

      db2.close();
    });

    it('should not lose existing data when migrations are run again', () => {
      const db1 = initializeDatabase(testDbPath);

      const transactionId = '523e4567-e89b-12d3-a456-426614174000';
      const insert = db1.prepare(
        'INSERT INTO triggers (id, source_system, event_type, source_id, raw_payload, idempotency_key, status) VALUES (?, ?, ?, ?, ?, ?, ?)'
      );
      insert.run(
        transactionId,
        'origin',
        'record-created',
        'source-event-123',
        JSON.stringify({ name: 'John Doe' }),
        `${transactionId}#trigger`,
        'pending'
      );

      db1.close();

      // Run migrations again
      const db2 = initializeDatabase(testDbPath);

      const result = db2
        .prepare('SELECT * FROM triggers WHERE id = ?')
        .get(transactionId) as Record<string, unknown>;

      expect(result).toBeDefined();
      expect(result.id).toBe(transactionId);

      db2.close();
    });
  });

  describe('actions table', () => {
    it('should migrate legacy queued actions to PENDING idempotently', () => {
      const setupDb = initializeDatabase(testDbPath);
      setupDb.exec(`
        DROP TABLE actions;
        CREATE TABLE actions (
          id TEXT PRIMARY KEY,
          transaction_id TEXT NOT NULL UNIQUE,
          action_type TEXT NOT NULL,
          status TEXT DEFAULT 'queued',
          raw_payload JSON,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          logged_to_core_at TIMESTAMP,
          FOREIGN KEY (transaction_id) REFERENCES triggers(id)
        )
      `);
      setupDb.prepare(
        'INSERT INTO triggers (id, source_system, event_type, source_id, raw_payload) VALUES (?, ?, ?, ?, ?)'
      ).run(
        'legacy-status-trigger',
        'origin',
        'legacy-event',
        'legacy-source',
        '{}'
      );
      setupDb.prepare(
        'INSERT INTO actions (id, transaction_id, action_type, status) VALUES (?, ?, ?, ?)'
      ).run('legacy-status-action', 'legacy-status-trigger', 'legacy_action', 'queued');
      setupDb.prepare(
        'DELETE FROM _schema_version WHERE version = ?'
      ).run(6);
      setupDb.close();

      const db = initializeDatabase(testDbPath);
      const action = db
        .prepare('SELECT status FROM actions WHERE id = ?')
        .get('legacy-status-action') as { status: string };

      expect(action.status).toBe('PENDING');

      const rerunDb = initializeDatabase(testDbPath);
      const rerunAction = rerunDb
        .prepare('SELECT status FROM actions WHERE id = ?')
        .get('legacy-status-action') as { status: string };
      expect(rerunAction.status).toBe('PENDING');

      rerunDb.close();
      db.close();
    });

    it('should default action status to PENDING and support processing states', () => {
      const db = initializeDatabase(testDbPath);

      const transactionId = 'status-action-transaction';
      db.prepare(
        'INSERT INTO triggers (id, source_system, event_type, source_id, raw_payload) VALUES (?, ?, ?, ?, ?)'
      ).run(
        transactionId,
        'origin',
        'record-created',
        'status-event',
        JSON.stringify({ name: 'Status Test' })
      );

      db.prepare(
        'INSERT INTO actions (id, transaction_id, target_system) VALUES (?, ?, ?)'
      ).run('status-action', transactionId, 'origin');

      const action = db
        .prepare('SELECT status FROM actions WHERE id = ?')
        .get('status-action') as { status: string };

      expect(action.status).toBe('PENDING');

      for (const status of ['PENDING', 'FAILED', 'PROCESSING']) {
        expect(() =>
          db.prepare(
            'UPDATE actions SET status = ? WHERE id = ?'
          ).run(status, 'status-action')
        ).not.toThrow();
      }

      db.close();
    });

    it('should create actions table with correct columns', () => {
      const db = initializeDatabase(testDbPath);

      // Verify table exists
      const tables = db
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='actions'")
        .all();
      expect(tables).toHaveLength(1);

      // Verify columns exist
      const columns = db.prepare('PRAGMA table_info(actions)').all() as Array<{
        name: string;
        type: string;
        notnull: number;
        dflt_value: string | null;
        pk: number;
      }>;
      const columnNames = columns.map((col) => col.name);

      expect(columnNames).toContain('id');
      expect(columnNames).toContain('transaction_id');
      expect(columnNames).toContain('action_index');
      expect(columnNames).toContain('target_system');
      expect(columnNames).toContain('transformed_payload');
      expect(columnNames).toContain('status');
      expect(columnNames).toContain('idempotency_key');
      expect(columnNames).toContain('created_at');
      expect(columnNames).toContain('updated_at');
      expect(columnNames).not.toContain('logged_to_core_at');

      db.close();
    });

    it('should create correct indexes on actions table', () => {
      const db = initializeDatabase(testDbPath);

      const indexes = db
        .prepare(
          "SELECT name, sql FROM sqlite_master WHERE type='index' AND tbl_name='actions'"
        )
        .all() as Array<{ name: string; sql: string }>;
      const indexNames = indexes.map((idx) => idx.name);

      expect(indexNames).toContain('idx_actions_transaction_id');
      expect(indexNames).toContain('idx_actions_status');
      expect(indexNames).toContain('idx_actions_status_updated_at');

      db.close();
    });

    it('should allow inserting and querying actions', () => {
      const db = initializeDatabase(testDbPath);

      const transactionId = '623e4567-e89b-12d3-a456-426614174000';
      const actionId = '723e4567-e89b-12d3-a456-426614174000';
      
      // Insert prerequisite trigger first
      db.prepare(
        'INSERT INTO triggers (id, source_system, event_type, source_id, raw_payload, idempotency_key, status) VALUES (?, ?, ?, ?, ?, ?, ?)'
      ).run(
        transactionId,
        'origin',
        'record-created',
        'source-event-123',
        JSON.stringify({ name: 'John Doe' }),
        `${transactionId}#trigger`,
        'pending'
      );
      
      const insert = db.prepare(
        'INSERT INTO actions (id, transaction_id, target_system, status, transformed_payload) VALUES (?, ?, ?, ?, ?)'
      );
      insert.run(
        actionId,
        transactionId,
        'destination',
        'PENDING',
        JSON.stringify({ bufferType: 'mock' })
      );

      const result = db
        .prepare('SELECT * FROM actions WHERE transaction_id = ?')
        .get(transactionId) as Record<string, unknown>;

      expect(result).toBeDefined();
      expect(result.target_system).toBe('destination');
      expect(result.status).toBe('PENDING');

      db.close();
    });

    it('should enforce unique constraint on (transaction_id, action_index)', () => {
      const db = initializeDatabase(testDbPath);

      const transactionId = '823e4567-e89b-12d3-a456-426614174000';
      
      // Insert prerequisite trigger first
      db.prepare(
        'INSERT INTO triggers (id, source_system, event_type, source_id, raw_payload, idempotency_key, status) VALUES (?, ?, ?, ?, ?, ?, ?)'
      ).run(
        transactionId,
        'origin',
        'record-created',
        'source-event-123',
        JSON.stringify({ name: 'John Doe' }),
        `${transactionId}#trigger`,
        'pending'
      );
      
      const insert = db.prepare(
        'INSERT INTO actions (id, transaction_id, action_index, target_system, status) VALUES (?, ?, ?, ?, ?)'
      );

      insert.run(
        '923e4567-e89b-12d3-a456-426614174000',
        transactionId,
        0,
        'destination',
        'PENDING'
      );

      expect(() => {
        insert.run(
          'a23e4567-e89b-12d3-a456-426614174000',
          transactionId,
          0,
          'destination',
          'PENDING'
        );
      }).toThrow();

      db.close();
    });
  });

  describe('results table', () => {
    it('should create results table with correct columns', () => {
      const db = initializeDatabase(testDbPath);

      // Verify table exists
      const tables = db
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='results'")
        .all();
      expect(tables).toHaveLength(1);

      // Verify columns exist
      const columns = db.prepare('PRAGMA table_info(results)').all() as Array<{
        name: string;
        type: string;
        notnull: number;
        dflt_value: string | null;
        pk: number;
      }>;
      const columnNames = columns.map((col) => col.name);

      expect(columnNames).toContain('id');
      expect(columnNames).toContain('transaction_id');
      expect(columnNames).toContain('action_index');
      expect(columnNames).toContain('http_status');
      expect(columnNames).toContain('response_payload');
      expect(columnNames).toContain('status');
      expect(columnNames).toContain('message');
      expect(columnNames).toContain('idempotency_key');
      expect(columnNames).toContain('created_at');
      expect(columnNames).not.toContain('logged_to_core_at');

      db.close();
    });

    it('should create correct indexes on results table', () => {
      const db = initializeDatabase(testDbPath);

      const indexes = db
        .prepare(
          "SELECT name, sql FROM sqlite_master WHERE type='index' AND tbl_name='results'"
        )
        .all() as Array<{ name: string; sql: string }>;
      const indexNames = indexes.map((idx) => idx.name);

      expect(indexNames).toContain('idx_results_transaction_id');
      expect(indexNames).toContain('idx_results_status');

      db.close();
    });

    it('should allow inserting and querying results', () => {
      const db = initializeDatabase(testDbPath);

      const transactionId = 'b23e4567-e89b-12d3-a456-426614174000';
      const actionId = 'c23e4567-e89b-12d3-a456-426614174000';
      const resultId = 'd23e4567-e89b-12d3-a456-426614174000';

      // Insert prerequisite trigger and action first
      db.prepare(
        'INSERT INTO triggers (id, source_system, event_type, source_id, raw_payload, idempotency_key, status) VALUES (?, ?, ?, ?, ?, ?, ?)'
      ).run(
        transactionId,
        'origin',
        'record-created',
        'source-event-123',
        JSON.stringify({ name: 'John Doe' }),
        `${transactionId}#trigger`,
        'pending'
      );

      db.prepare(
        'INSERT INTO actions (id, transaction_id, action_index, target_system, status) VALUES (?, ?, ?, ?, ?)'
      ).run(
        actionId,
        transactionId,
        0,
        'destination',
        'PENDING'
      );

      const insert = db.prepare(
        'INSERT INTO results (id, transaction_id, action_index, status, message, response_payload) VALUES (?, ?, ?, ?, ?, ?)'
      );
      insert.run(
        resultId,
        transactionId,
        0,
        'success',
        'Action logged to Core successfully',
        null
      );

      const result = db
        .prepare('SELECT * FROM results WHERE transaction_id = ?')
        .get(transactionId) as Record<string, unknown>;

      expect(result).toBeDefined();
      expect(result.status).toBe('success');
      expect(result.message).toBe('Action logged to Core successfully');

      db.close();
    });

    it('should enforce unique constraint on (transaction_id, action_index)', () => {
      const db = initializeDatabase(testDbPath);

      const transactionId = 'e23e4567-e89b-12d3-a456-426614174000';
      
      // Insert prerequisite trigger and action first
      db.prepare(
        'INSERT INTO triggers (id, source_system, event_type, source_id, raw_payload, idempotency_key, status) VALUES (?, ?, ?, ?, ?, ?, ?)'
      ).run(
        transactionId,
        'origin',
        'record-created',
        'source-event-123',
        JSON.stringify({ name: 'John Doe' }),
        `${transactionId}#trigger`,
        'pending'
      );

      const actionId1 = 'g23e4567-e89b-12d3-a456-426614174000';
      db.prepare(
        'INSERT INTO actions (id, transaction_id, action_index, target_system, status) VALUES (?, ?, ?, ?, ?)'
      ).run(
        actionId1,
        transactionId,
        0,
        'destination',
        'PENDING'
      );
      
      const insert = db.prepare(
        'INSERT INTO results (id, transaction_id, action_index, status, message, response_payload) VALUES (?, ?, ?, ?, ?, ?)'
      );

      insert.run(
        'f23e4567-e89b-12d3-a456-426614174000',
        transactionId,
        0,
        'success',
        'First result',
        null
      );

      expect(() => {
        insert.run(
          'h23e4567-e89b-12d3-a456-426614174000',
          transactionId,
          0,
          'success',
          'Second result',
          null
        );
      }).toThrow();

      db.close();
    });
  });

  describe('database file location', () => {
    it('should create database at the default APP Database location', () => {
      const dbPath = path.join(__dirname, '../../../.data/app.db');
      const dataDir = path.dirname(dbPath);

      // Clean up if exists
      if (fs.existsSync(dbPath)) {
        fs.unlinkSync(dbPath);
      }
      if (!fs.existsSync(dataDir)) {
        fs.mkdirSync(dataDir, { recursive: true });
      }

      const db = initializeDatabase(dbPath);

      expect(fs.existsSync(dbPath)).toBe(true);

      db.close();

      // Clean up
      fs.unlinkSync(dbPath);
    });
  });

  describe('migration #8: pluggable architecture tables', () => {
    it('requeues completed mapping writes failed before the canonical registry exists', () => {
      const db = initializeDatabase(testDbPath);
      const transactionId = 'transaction-mapping-recovery';
      const logger = new TARLogger();
      logger.logTrigger(
        db,
        transactionId,
        'origin',
        'record-created',
        'profile-42',
        {},
      );
      logger.logAction(
        db,
        transactionId,
        0,
        'destination',
        { recordKey: 'profile-42' },
        'destination.createProfile',
        undefined,
        {
          entityId: 'entity-profile',
          internalId: 'profile-1',
          targetSystem: 'destination',
        },
      );
      logger.updateTriggerStatus(db, transactionId, 'processed');
      const action = db.prepare(`
        SELECT id FROM actions WHERE transaction_id = ?
      `).get(transactionId) as { id: string };
      logger.recordDeliveryAttempt(db, {
        actionId: action.id,
        transactionId,
        actionIndex: 0,
        attemptNumber: 1,
        phase: 'MAPPING_PERSISTENCE',
        status: 'FAILED',
        httpStatus: 201,
        responsePayload: { id: 'destination-1' },
        message:
          'MAPPING_PERSISTENCE: AppClient replaceMapping failed (CONSTRAINT_VIOLATION): FOREIGN KEY constraint failed',
        nextActionStatus: 'FAILED',
        deliveryCompleted: {
          at: '2026-11-29 18:00:00',
          httpStatus: 201,
          responsePayload: { id: 'destination-1' },
          externalId: 'destination-1',
        },
      });
      db.prepare(`
        DELETE FROM _entity_schema_version
        WHERE name = 'canonical-identity-profile-system-registry'
      `).run();
      db.close();

      const migrated = initializeDatabase(testDbPath);

      expect(migrated.prepare(`
        SELECT status, delivery_phase, delivery_external_id
        FROM actions
        WHERE transaction_id = ?
      `).get(transactionId)).toEqual({
        status: 'PENDING',
        delivery_phase: 'MAPPING_PERSISTENCE',
        delivery_external_id: 'destination-1',
      });
      expect(migrated.prepare(`
        SELECT status, message
        FROM results
        WHERE transaction_id = ?
      `).get(transactionId)).toEqual({
        status: 'RETRY_PENDING',
        message: 'MAPPING_PERSISTENCE: retry pending after APP registry repair',
      });
      migrated.close();
    });

    it('runs host entity migrations after engine migrations and validates last', () => {
      const calls: string[] = [];
      const hostPersistence = createEntityPersistenceContribution({
        migrations: [{
          name: 'host-members',
          apply: (database) => {
            const actions = database.prepare(`
              SELECT name FROM sqlite_master
              WHERE type = 'table' AND name = 'actions'
            `).get();
            expect(actions).toEqual({ name: 'actions' });
            database.exec(`
              CREATE TABLE host_members (
                id TEXT PRIMARY KEY
              )
            `);
            calls.push('apply');
          },
          validate: (database) => {
            expect(database.prepare(`
              SELECT name FROM sqlite_master
              WHERE type = 'table' AND name = 'host_members'
            `).get()).toEqual({ name: 'host_members' });
            calls.push('validate');
          },
        }],
      });
      const db = initializeDatabase(
        testDbPath,
        undefined,
        mergeEntityPersistenceContributions(
          fixtureEntityPersistence,
          hostPersistence,
        ),
      );

      try {
        expect(calls).toEqual(['apply', 'validate']);
        expect(db.prepare('PRAGMA table_info(identities)').all()).toHaveLength(7);
      } finally {
        db.close();
      }
    });

    it('should create tables, foreign keys, indices, and enforce basic CRUD constraints', () => {
      const db = initializeDatabase(testDbPath);
      db.close();

      const rerunDb = initializeDatabase(testDbPath);

      const requiredTables = [
        'systems',
        'entities',
        'mappings',
        'sync_logs',
        'polling_runs',
        'reconciliation_runs',
      ];
      const tableNames = rerunDb
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all() as Array<{ name: string }>;
      for (const tableName of requiredTables) {
        expect(tableNames.map((table) => table.name)).toContain(tableName);
      }

      const systemId = 'system-origin';
      rerunDb
        .prepare(
          'INSERT OR IGNORE INTO systems (id, name, type, enabled) VALUES (?, ?, ?, ?)'
        )
        .run(systemId, 'Origin', 'postgres', 1);

      rerunDb
        .prepare(
          'INSERT OR IGNORE INTO entities (id, name, zod_schema) VALUES (?, ?, ?)'
        )
        .run('entity-profile', 'Profile', JSON.stringify({
          type: 'object',
          properties: { email: { type: 'string' } },
        }));

      rerunDb
        .prepare(
          'INSERT INTO mappings (id, entity_id, system_id, internal_id, external_id, identifier, state) VALUES (?, ?, ?, ?, ?, ?, ?)'
        )
        .run(
          'mapping-1',
          'entity-profile',
          systemId,
          'origin-5',
          'destination-42',
          'jane@example.com',
          'MAPPED'
        );

      rerunDb
        .prepare(
          "INSERT INTO mappings (id, entity_id, system_id, internal_id, external_id, state) VALUES (?, ?, ?, ?, ?, 'ARCHIVED')"
        )
        .run(
          'mapping-duplicate',
          'entity-profile',
          systemId,
          'origin-5',
          'destination-42'
        );
      expect(rerunDb.prepare(`
        SELECT COUNT(*) AS count FROM mappings
        WHERE entity_id = ? AND system_id = ? AND state = 'MAPPED'
      `).get('entity-profile', systemId)).toEqual({ count: 1 });

      rerunDb
        .prepare(
          'INSERT INTO polling_runs (id, system_id, entity_id, record_count, status) VALUES (?, ?, ?, ?, ?)'
        )
        .run('poll-1', systemId, 'entity-profile', 1, 'SUCCESS');

      rerunDb
        .prepare(
          `INSERT INTO sync_logs (
            id, system_id, entity_id, external_id, identifier, payload,
            identity_projection, transfer_projection, source_representation,
            observation_metadata, sync_run_id, polling_run_id,
            reconciliation_state
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          'sync-1',
          systemId,
          'entity-profile',
          'origin-5',
          'jane@example.com',
          JSON.stringify({ email: 'jane@example.com' }),
          JSON.stringify({ email: 'jane@example.com' }),
          JSON.stringify({ email: 'jane@example.com' }),
          JSON.stringify({ email: 'jane@example.com' }),
          JSON.stringify({ migrated: false }),
          'run-1',
          'poll-1',
          'UNMAPPED'
        );

      expect(() => {
        rerunDb
          .prepare(
            `INSERT INTO sync_logs (
              id, system_id, entity_id, external_id,
              identity_projection, transfer_projection, source_representation,
              observation_metadata, sync_run_id, polling_run_id
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            'sync-duplicate',
            systemId,
            'entity-profile',
            'origin-5',
            '{}',
            '{}',
            '{}',
            '{}',
            'run-1',
            'poll-1',
          );
      }).toThrow();

      rerunDb
        .prepare(
          'INSERT OR IGNORE INTO systems (id, name, type, enabled) VALUES (?, ?, ?, ?)'
        )
        .run('system-destination', 'Destination', 'mysql', 1);

      rerunDb
        .prepare(
          'INSERT INTO reconciliation_runs (id, source_system_id, target_system_id, entity_id, matched_count, unmapped_count, pending_manual_review_count, status, policy_satisfied) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
        )
        .run(
          'reconcile-1',
          systemId,
          'system-destination',
          'entity-profile',
          1,
          0,
          0,
          'SUCCESS',
          1
        );

      rerunDb
        .prepare("UPDATE mappings SET state = 'PENDING_MANUAL_REVIEW' WHERE id = ?")
        .run('mapping-1');
      const updatedMapping = rerunDb
        .prepare('SELECT state FROM mappings WHERE id = ?')
        .get('mapping-1') as { state: string };
      expect(updatedMapping.state).toBe('PENDING_MANUAL_REVIEW');

      rerunDb
        .prepare('DELETE FROM sync_logs WHERE id = ?')
        .run('sync-1');
      const deletedSyncLog = rerunDb
        .prepare('SELECT id FROM sync_logs WHERE id = ?')
        .get('sync-1');
      expect(deletedSyncLog).toBeUndefined();

      rerunDb.close();

      const verifyDb = initializeDatabase(testDbPath);

      const requiredIndices = [
        'idx_mappings_entity',
        'idx_mappings_system',
        'idx_mappings_lookup',
        'idx_sync_logs_run',
        'idx_sync_logs_polling_run',
        'idx_sync_logs_lookup',
        'idx_polling_runs_system',
        'idx_reconciliation_runs_entity',
      ];
      const indices = verifyDb
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index'")
        .all() as Array<{ name: string }>;
      for (const indexName of requiredIndices) {
        expect(indices.map((index) => index.name)).toContain(indexName);
      }

      const mappingForeignKeys = verifyDb
        .prepare('PRAGMA foreign_key_list(mappings)')
        .all() as Array<{ table: string }>;
      expect(mappingForeignKeys.map((foreignKey) => foreignKey.table)).toEqual(
        expect.arrayContaining(['entities', 'systems'])
      );

      const syncLogForeignKeys = verifyDb
        .prepare('PRAGMA foreign_key_list(sync_logs)')
        .all() as Array<{ table: string }>;
      expect(syncLogForeignKeys.map((foreignKey) => foreignKey.table)).toEqual(
        expect.arrayContaining(['entities', 'polling_runs', 'systems'])
      );
      const syncLogColumns = verifyDb
        .prepare('PRAGMA table_info(sync_logs)')
        .all() as Array<{ name: string }>;
      expect(syncLogColumns.map(({ name }) => name)).toEqual(
        expect.arrayContaining([
          'polling_run_id',
          'identity_projection',
          'transfer_projection',
          'source_representation',
          'observation_metadata',
          'source_version_kind',
          'source_version',
        ]),
      );
      const desireObservationColumns = verifyDb
        .prepare('PRAGMA table_info(desire_observations)')
        .all() as Array<{ name: string }>;
      expect(desireObservationColumns.map(({ name }) => name)).toEqual(
        expect.arrayContaining([
          'source_version_kind',
          'source_version',
        ]),
      );
      const desiredProjectionColumns = verifyDb
        .prepare('PRAGMA table_info(desired_projections)')
        .all() as Array<{ name: string }>;
      expect(desiredProjectionColumns.map(({ name }) => name)).toEqual(
        expect.arrayContaining([
          'source_version_kind',
          'source_version',
        ]),
      );

      const pollingRunForeignKeys = verifyDb
        .prepare('PRAGMA foreign_key_list(polling_runs)')
        .all() as Array<{ table: string }>;
      expect(pollingRunForeignKeys.map((foreignKey) => foreignKey.table)).toEqual(
        expect.arrayContaining(['entities', 'systems'])
      );

      const reconciliationForeignKeys = verifyDb
        .prepare('PRAGMA foreign_key_list(reconciliation_runs)')
        .all() as Array<{ table: string }>;
      expect(reconciliationForeignKeys.map((foreignKey) => foreignKey.table)).toEqual(
        expect.arrayContaining(['entities', 'systems'])
      );

      verifyDb.close();
    });
  });

  describe('migration #9: mapped identity uniqueness', () => {
    it('allows pending ambiguity but rejects a second mapped external identity', () => {
      const db = initializeDatabase(testDbPath);
      db.prepare(
        'INSERT OR IGNORE INTO systems (id, name, type) VALUES (?, ?, ?)',
      ).run('system-origin', 'Origin', 'postgres');
      db.prepare(
        'INSERT OR IGNORE INTO entities (id, name, zod_schema) VALUES (?, ?, ?)',
      ).run('entity-profile', 'Profile', '{}');

      const insert = db.prepare(`
        INSERT INTO mappings (
          id, entity_id, system_id, internal_id, external_id, state
        ) VALUES (?, 'entity-profile', 'system-origin', ?, 'origin-1', ?)
      `);

      insert.run('pending-1', 'canonical-1', 'PENDING_MANUAL_REVIEW');
      insert.run('pending-2', 'canonical-2', 'PENDING_MANUAL_REVIEW');
      db.prepare(`
        UPDATE mappings SET state = 'MAPPED' WHERE id = 'pending-1'
      `).run();

      expect(() => {
        db.prepare(`
          UPDATE mappings SET state = 'MAPPED' WHERE id = 'pending-2'
        `).run();
      }).toThrow();

      db.prepare(`
        INSERT INTO mappings (
          id, entity_id, system_id, internal_id, external_id, state
        ) VALUES (
          'pending-other-external',
          'entity-profile',
          'system-origin',
          'canonical-1',
          'origin-2',
          'PENDING_MANUAL_REVIEW'
        )
      `).run();
      expect(() => {
        db.prepare(`
          UPDATE mappings
          SET state = 'MAPPED'
          WHERE id = 'pending-other-external'
        `).run();
      }).toThrow();

      db.close();
    });
  });

  describe('migration #10: canonical TAR action and result tables', () => {
    const legacyActionsDdl = `
      CREATE TABLE actions (
        id TEXT PRIMARY KEY,
        transaction_id TEXT NOT NULL UNIQUE,
        action_type TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'PENDING',
        raw_payload JSON,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP,
        logged_to_core_at TIMESTAMP,
        FOREIGN KEY (transaction_id) REFERENCES triggers(id)
      )
    `;
    const legacyResultsDdl = `
      CREATE TABLE results (
        id TEXT PRIMARY KEY,
        transaction_id TEXT NOT NULL UNIQUE,
        action_id TEXT NOT NULL,
        status TEXT DEFAULT 'pending',
        message TEXT,
        raw_payload JSON,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        logged_to_core_at TIMESTAMP,
        FOREIGN KEY (transaction_id) REFERENCES triggers(id),
        FOREIGN KEY (action_id) REFERENCES actions(id)
      )
    `;

    it('upgrades legacy single-Action rows to action_index 0 and allows multiple Actions per Trigger', () => {
      const db = initializeDatabase(testDbPath);
      const transactionId = 'f23e4567-e89b-12d3-a456-426614174000';
      db.prepare(
        "INSERT INTO triggers (id, source_system, event_type, source_id, raw_payload, idempotency_key, status) VALUES (?, 'origin', 'record-created', 'src-1', '{}', ?, 'pending')"
      ).run(transactionId, `${transactionId}#trigger`);

      db.exec('DROP TABLE results');
      db.exec('DROP TABLE actions');
      db.exec(legacyActionsDdl);
      db.exec(legacyResultsDdl);
      db.prepare(
        "INSERT INTO actions (id, transaction_id, action_type, status, raw_payload) VALUES ('legacy-action', ?, 'buffer_to_destination', 'SHIPPED', '{}')"
      ).run(transactionId);
      db.prepare(
        "INSERT INTO results (id, transaction_id, action_id, status) VALUES ('legacy-result', ?, 'legacy-action', 'SUCCESS')"
      ).run(transactionId);
      db.prepare("DELETE FROM _schema_version WHERE version = 10").run();
      db.close();

      const upgraded = initializeDatabase(testDbPath);
      const action = upgraded
        .prepare("SELECT action_index, status FROM actions WHERE id = 'legacy-action'")
        .get() as { action_index: number; status: string };
      expect(action).toEqual({ action_index: 0, status: 'SHIPPED' });

      const result = upgraded
        .prepare("SELECT action_index, status FROM results WHERE id = 'legacy-result'")
        .get() as { action_index: number; status: string };
      expect(result).toEqual({ action_index: 0, status: 'SUCCESS' });

      upgraded
        .prepare(
          "INSERT INTO actions (id, transaction_id, action_index, target_system, transformed_payload, status) VALUES ('second-action', ?, 1, 'destination', '{}', 'PENDING')"
        )
        .run(transactionId);
      expect(() =>
        upgraded
          .prepare(
            "INSERT INTO actions (id, transaction_id, action_index, target_system, transformed_payload, status) VALUES ('dup-action', ?, 1, 'destination', '{}', 'PENDING')"
          )
          .run(transactionId)
      ).toThrow();

      upgraded.close();
    });

    it('creates canonical Action and Result columns without retained legacy fields', () => {
      const db = initializeDatabase(testDbPath);
      const actionColumns = db
        .prepare('PRAGMA table_info(actions)')
        .all() as Array<{ name: string }>;
      const resultColumns = db
        .prepare('PRAGMA table_info(results)')
        .all() as Array<{ name: string }>;

      expect(actionColumns.map((column) => column.name).slice(0, 9)).toEqual([
        'id',
        'transaction_id',
        'action_index',
        'target_system',
        'transformed_payload',
        'status',
        'idempotency_key',
        'created_at',
        'updated_at',
      ]);
      expect(resultColumns.map((column) => column.name)).toEqual([
        'id',
        'transaction_id',
        'action_index',
        'http_status',
        'response_payload',
        'status',
        'message',
        'idempotency_key',
        'created_at',
      ]);

      db.close();
    });

    it('is idempotent when initialization runs again', () => {
      initializeDatabase(testDbPath).close();
      const db = initializeDatabase(testDbPath);
      const columns = db.prepare('PRAGMA table_info(actions)').all() as Array<{ name: string }>;
      expect(columns.map((c) => c.name)).toContain('action_index');
      db.close();
    });

    it('records independently versioned Client Project migrations', () => {
      const calls: string[] = [];
      const contribution = createEntityPersistenceContribution({
        migrations: [{
          version: 1,
          name: 'client-orders',
          apply: (database) => {
            expect(database.prepare(`
              SELECT version FROM _schema_version WHERE version = 21
            `).get()).toEqual({ version: 21 });
            database.exec('CREATE TABLE client_orders (id TEXT PRIMARY KEY)');
            calls.push('apply');
          },
          validate: (database) => {
            expect(database.prepare(`
              SELECT id FROM client_orders
            `).all()).toEqual([]);
            calls.push('validate');
          },
        }],
      });

      initializeDatabase(
        testDbPath,
        getFixtureRegistry(),
        contribution,
      ).close();
      initializeDatabase(
        testDbPath,
        getFixtureRegistry(),
        contribution,
      ).close();

      const db = new Database(testDbPath);
      expect(db.prepare(`
        SELECT version, name FROM _entity_schema_version
        WHERE name = 'client-orders'
      `).get()).toEqual({
        version: 1,
        name: 'client-orders',
      });
      expect(db.prepare(`
        SELECT COUNT(*) AS count
        FROM _entity_schema_version
        WHERE name = 'client-orders'
      `).get()).toEqual({ count: 1 });
      db.close();
      expect(calls).toEqual(['apply', 'validate', 'validate']);
    });

    it('records a Client migration adopted from an Engine migration marker', () => {
      const apply = vi.fn();
      const contribution = createEntityPersistenceContribution({
        migrations: [{
          version: 1,
          name: 'client-orders',
          adoptedEngineVersion: 21,
          apply,
        }],
      });

      initializeDatabase(
        testDbPath,
        getFixtureRegistry(),
        contribution,
      ).close();

      const db = new Database(testDbPath);
      expect(db.prepare(`
        SELECT name, version FROM _entity_schema_version
        WHERE name = 'client-orders'
      `).all()).toEqual([{
        name: 'client-orders',
        version: 1,
      }]);
      expect(db.prepare(`
        SELECT COUNT(*) AS count
        FROM _entity_schema_version
        WHERE name = 'client-orders'
      `).get()).toEqual({ count: 1 });
      db.close();
      expect(apply).not.toHaveBeenCalled();
    });

    it('rejects a Client Project migration version changed under the same name', () => {
      const first = createEntityPersistenceContribution({
        migrations: [{
          version: 1,
          name: 'client-orders',
          apply: (database) => {
            database.exec('CREATE TABLE client_orders (id TEXT PRIMARY KEY)');
          },
        }],
      });
      const changed = createEntityPersistenceContribution({
        migrations: [{
          version: 2,
          name: 'client-orders',
          apply: vi.fn(),
        }],
      });

      initializeDatabase(
        testDbPath,
        getFixtureRegistry(),
        first,
      ).close();

      expect(() => initializeDatabase(
        testDbPath,
        getFixtureRegistry(),
        changed,
      )).toThrow(
        'Migration client-orders is already recorded with version 1, not 2',
      );
      const db = new Database(testDbPath);
      expect(db.prepare(`
        SELECT name, version FROM _entity_schema_version
        WHERE name = 'client-orders'
      `).all()).toEqual([{
        name: 'client-orders',
        version: 1,
      }]);
      expect(db.prepare(`
        SELECT COUNT(*) AS count
        FROM _entity_schema_version
        WHERE name = 'client-orders'
      `).get()).toEqual({ count: 1 });
      db.close();
      expect(changed.migrations[0].apply).not.toHaveBeenCalled();
    });

    describe('migration #14: canonical Identity and Profile identities', () => {
      it('materialises separate registry-owned identity tables', () => {
        const db = initializeDatabase(testDbPath);

        const identityColumns = db.prepare('PRAGMA table_info(identities)')
          .all() as Array<{ name: string }>;
        const profileColumns = db.prepare('PRAGMA table_info(profiles)')
          .all() as Array<{ name: string }>;
        const profileForeignKeys = db.prepare('PRAGMA foreign_key_list(profiles)')
          .all() as Array<{ table: string; from: string; to: string }>;

        expect(identityColumns.map(({ name }) => name)).toEqual([
          'id',
          'first_name',
          'last_name',
          'email',
          'created_at',
          'updated_at',
          'deleted_at',
        ]);
        expect(profileColumns.map(({ name }) => name)).toEqual([
          'id',
          'profile_id',
          'identity_id',
          'manager_profile_id',
          'created_at',
          'updated_at',
          'deleted_at',
        ]);
        expect(identityEntityDefinition.fields
          .filter(({ persistence }) => persistence === 'persistent')
          .map(({ columnName, name }) => columnName ?? name))
          .toEqual(['first_name', 'last_name', 'email']);
        expect(profileEntityDefinition.relationships
          .filter(({ persistence }) => persistence === 'persistent')
          .map(({ columnName, name }) => columnName ?? name))
          .toEqual(['identity_id', 'manager_profile_id']);
        expect(profileForeignKeys).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              table: 'identities',
              from: 'identity_id',
              to: 'id',
            }),
            expect.objectContaining({
              table: 'profiles',
              from: 'manager_profile_id',
              to: 'id',
            }),
          ]),
        );

        db.close();
      });

      it('fails startup when identity schema drifts from the registry', () => {
        initializeDatabase(testDbPath).close();
        const raw = new Database(testDbPath);
        raw.exec('ALTER TABLE identities ADD COLUMN unexpected TEXT');
        raw.close();

        expect(() => initializeDatabase(testDbPath)).toThrow(
          'APP schema drift for identities',
        );
      });

      it('preserves archived timestamps when upgrading existing mappings', () => {
        const db = initializeDatabase(testDbPath);
        db.prepare(
          'INSERT OR IGNORE INTO systems (id, name, type) VALUES (?, ?, ?)',
        ).run('system-origin', 'Origin', 'postgres');
        db.prepare(
          'INSERT OR IGNORE INTO entities (id, name, zod_schema) VALUES (?, ?, ?)',
        ).run('entity-profile', 'Profile', '{}');
        db.prepare(`
          INSERT INTO mappings (
            id, entity_id, system_id, internal_id, external_id, state, archived_at
          ) VALUES (?, ?, ?, ?, ?, 'ARCHIVED', ?)
        `).run(
          'mapping-legacy-archived',
          'entity-profile',
          'system-origin',
          'profile-1',
          'origin-1',
          '2026-01-02 03:04:05',
        );
        db.prepare('DELETE FROM _schema_version WHERE version = 14').run();
        db.prepare(`
          DELETE FROM _entity_schema_version
          WHERE name = 'canonical-identity-profile'
        `).run();
        db.close();

        const migrated = initializeDatabase(testDbPath);
        expect(migrated.prepare(`
          SELECT state, archived_at
          FROM mappings
          WHERE id = 'mapping-legacy-archived'
        `).get()).toEqual({
          state: 'ARCHIVED',
          archived_at: '2026-01-02 03:04:05',
        });
        migrated.close();
      });

      it('preserves archived mapping history with one active mapping per direction', () => {
        const db = initializeDatabase(testDbPath);
        db.prepare(
          'INSERT OR IGNORE INTO systems (id, name, type) VALUES (?, ?, ?)',
        ).run('system-origin', 'Origin', 'postgres');
        db.prepare(
          'INSERT OR IGNORE INTO entities (id, name, zod_schema) VALUES (?, ?, ?)',
        ).run('entity-profile', 'Profile', '{}');
        const insert = db.prepare(`
          INSERT INTO mappings (
            id, entity_id, system_id, internal_id, external_id, state, archived_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?)
        `);

        insert.run(
          'mapping-archived',
          'entity-profile',
          'system-origin',
          'canonical-1',
          'origin-1',
          'ARCHIVED',
          '2026-01-01 00:00:00',
        );
        insert.run(
          'mapping-active',
          'entity-profile',
          'system-origin',
          'canonical-1',
          'origin-1',
          'MAPPED',
          null,
        );

        expect(() => insert.run(
          'mapping-duplicate-external',
          'entity-profile',
          'system-origin',
          'canonical-2',
          'origin-1',
          'MAPPED',
          null,
        )).toThrow();
        expect(() => insert.run(
          'mapping-duplicate-canonical',
          'entity-profile',
          'system-origin',
          'canonical-1',
          'origin-2',
          'MAPPED',
          null,
        )).toThrow();
        expect(db.prepare('SELECT COUNT(*) AS count FROM mappings').get())
          .toEqual({ count: 2 });

        db.close();
      });
    });
  });

  describe('migration 11: trigger processing claim', () => {
    it('adds processing_started_at to a legacy triggers table and is idempotent', () => {
      const legacy = new Database(':memory:');
      legacy.exec('CREATE TABLE triggers (id TEXT PRIMARY KEY, status TEXT)');

      addTriggerProcessingClaim(legacy);
      addTriggerProcessingClaim(legacy);

      const columns = legacy.prepare('PRAGMA table_info(triggers)').all() as Array<{ name: string }>;
      expect(columns.filter((c) => c.name === 'processing_started_at')).toHaveLength(1);
      legacy.close();
    });
  });

  describe('migration 12: authoritative APP storage', () => {
    it('removes shipping metadata while preserving legacy TAR and mapping records', () => {
      const legacy = new Database(testDbPath);
      legacy.exec(`
        CREATE TABLE _schema_version (
          version INTEGER PRIMARY KEY,
          applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );
        INSERT INTO _schema_version (version)
        VALUES (1), (2), (3), (4), (5), (6), (7), (8), (9), (10), (11);
        CREATE TABLE triggers (
          id TEXT PRIMARY KEY,
          source_system TEXT NOT NULL,
          event_type TEXT NOT NULL,
          source_id TEXT NOT NULL,
          raw_payload JSON NOT NULL,
          idempotency_key TEXT UNIQUE,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          logged_to_core_at TIMESTAMP,
          status TEXT DEFAULT 'pending',
          shipped_to_core_at TIMESTAMP,
          processing_started_at TIMESTAMP
        );
        CREATE TABLE actions (
          id TEXT PRIMARY KEY,
          transaction_id TEXT NOT NULL,
          action_index INTEGER NOT NULL,
          target_system TEXT,
          transformed_payload JSON,
          status TEXT NOT NULL DEFAULT 'PENDING',
          idempotency_key TEXT UNIQUE,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          logged_to_core_at TIMESTAMP
        );
        CREATE TABLE results (
          id TEXT PRIMARY KEY,
          transaction_id TEXT NOT NULL,
          action_index INTEGER NOT NULL,
          http_status INTEGER,
          response_payload JSON,
          status TEXT,
          message TEXT,
          idempotency_key TEXT UNIQUE,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          logged_to_core_at TIMESTAMP
        );
        CREATE TABLE mappings (
          id TEXT PRIMARY KEY,
          internal_id TEXT NOT NULL,
          external_id TEXT NOT NULL
        );
      `);
      legacy.prepare(`
        INSERT INTO triggers (
          id, source_system, event_type, source_id, raw_payload,
          logged_to_core_at, shipped_to_core_at, status
        ) VALUES (
          'legacy-trigger', 'origin', 'profile-created', 'source-1', '{"recordKey":"1"}',
          CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, 'processed'
        )
      `).run();
      legacy.prepare(`
        INSERT INTO actions (
          id, transaction_id, action_index, target_system, transformed_payload,
          status, logged_to_core_at
        ) VALUES (
          'legacy-action', 'legacy-trigger', 0, 'destination', '{"recordKey":"1"}',
          'SHIPPED', CURRENT_TIMESTAMP
        )
      `).run();
      legacy.prepare(`
        INSERT INTO results (
          id, transaction_id, action_index, http_status, response_payload,
          status, logged_to_core_at
        ) VALUES (
          'legacy-result', 'legacy-trigger', 0, 200, '{"id":"destination-1"}',
          'SUCCESS', CURRENT_TIMESTAMP
        )
      `).run();
      legacy.prepare(`
        INSERT INTO mappings (id, internal_id, external_id)
        VALUES ('legacy-mapping', 'profile-1', 'destination-1')
      `).run();
      legacy.close();

      const migrated = initializeDatabase(testDbPath);

      expect(migrated.prepare(
        'SELECT id, status FROM triggers WHERE id = ?',
      ).get('legacy-trigger')).toEqual({
        id: 'legacy-trigger',
        status: 'processed',
      });
      expect(migrated.prepare(
        'SELECT id, transformed_payload, status FROM actions WHERE id = ?',
      ).get('legacy-action')).toEqual({
        id: 'legacy-action',
        transformed_payload: '{"recordKey":"1"}',
        status: 'PENDING',
      });
      expect(migrated.prepare(
        'SELECT id, response_payload, status FROM results WHERE id = ?',
      ).get('legacy-result')).toEqual({
        id: 'legacy-result',
        response_payload: '{"id":"destination-1"}',
        status: 'SUCCESS',
      });
      expect(migrated.prepare(
        'SELECT * FROM mappings WHERE id = ?',
      ).get('legacy-mapping')).toMatchObject({
        id: 'legacy-mapping',
        internal_id: 'profile-1',
        external_id: 'destination-1',
        entity_id: 'entity-profile',
        system_id: 'system-destination',
        state: 'MAPPED',
      });
      for (const table of ['triggers', 'actions', 'results']) {
        const columns = migrated.prepare(`PRAGMA table_info(${table})`)
          .all() as Array<{ name: string }>;
        expect(columns.map(({ name }) => name)).not.toContain('logged_to_core_at');
        expect(columns.map(({ name }) => name)).not.toContain('shipped_to_core_at');
      }

      migrated.close();
    });
  });

  it('does not publish legacy Sync Logs without complete Poll Run evidence', () => {
    const db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    db.exec(`
      CREATE TABLE systems (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL UNIQUE,
        type TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE entities (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL UNIQUE,
        zod_schema JSON NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE polling_runs (
        id TEXT PRIMARY KEY,
        system_id TEXT NOT NULL,
        entity_id TEXT,
        started_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        completed_at TIMESTAMP,
        record_count INTEGER NOT NULL DEFAULT 0,
        error_message TEXT,
        status TEXT NOT NULL DEFAULT 'RUNNING',
        FOREIGN KEY (system_id) REFERENCES systems(id),
        FOREIGN KEY (entity_id) REFERENCES entities(id)
      );
      CREATE TABLE sync_logs (
        id TEXT PRIMARY KEY,
        system_id TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        external_id TEXT NOT NULL,
        identifier TEXT,
        payload JSON,
        sync_run_id TEXT NOT NULL,
        reconciliation_state TEXT NOT NULL DEFAULT 'UNMAPPED',
        reconciled_at TIMESTAMP,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
      INSERT INTO systems (id, name, type) VALUES ('system-origin', 'Origin', 'postgres');
      INSERT INTO entities (id, name, zod_schema)
      VALUES ('entity-profile', 'Profile', '{}');
      INSERT INTO sync_logs (
        id, system_id, entity_id, external_id, payload, sync_run_id
      ) VALUES (
        'legacy-log', 'system-origin', 'entity-profile', '1', '{}', 'legacy-run'
      );
    `);

    migratePollAndSync(db);

    const migration = db.prepare(`
      SELECT p.status, p.error_message
      FROM sync_logs AS l
      JOIN polling_runs AS p ON p.id = l.polling_run_id
      WHERE l.id = 'legacy-log'
    `).get();
    expect(migration).toEqual({
      status: 'PARTIAL',
      error_message: 'Legacy Sync Logs were not verified as a complete snapshot',
    });
    db.close();
  });

  describe('migration 13: independent processing and delivery retries', () => {
    it('adds separate Trigger and Action attempt state plus Action attempt history', () => {
      const db = initializeDatabase(testDbPath);

      const triggerColumns = db.prepare('PRAGMA table_info(triggers)')
        .all() as Array<{ name: string }>;
      const actionColumns = db.prepare('PRAGMA table_info(actions)')
        .all() as Array<{ name: string }>;
      const attemptTable = db.prepare(`
        SELECT name
        FROM sqlite_master
        WHERE type = 'table' AND name = 'action_delivery_attempts'
      `).get();

      expect(triggerColumns.map(({ name }) => name)).toEqual(
        expect.arrayContaining([
          'processing_attempts',
          'processing_error',
        ]),
      );
      expect(actionColumns.map(({ name }) => name)).toEqual(
        expect.arrayContaining([
          'operation',
          'target_id',
          'mapping_intent',
          'delivery_attempts',
          'delivery_started_at',
          'delivery_phase',
          'delivery_completed_at',
          'delivery_http_status',
          'delivery_external_id',
          'delivery_response_payload',
          'delivery_error',
        ]),
      );
      expect(attemptTable).toEqual({ name: 'action_delivery_attempts' });

      db.close();
    });

    it('backfills the claim time of pre-existing processing Actions', () => {
      const db = initializeDatabase(testDbPath);
      db.exec(`
        INSERT INTO triggers (
          id, source_system, event_type, source_id, raw_payload
        ) VALUES ('processing-trigger', 'origin', 'created', 'source', '{}');
        INSERT INTO actions (
          id, transaction_id, action_index, target_system, status,
          delivery_started_at, updated_at
        ) VALUES (
          'processing-action', 'processing-trigger', 0, 'destination',
          'PROCESSING', NULL, '2026-01-01 00:00:00'
        );
      `);

      separateProcessingAndDelivery(db);

      expect(db.prepare(`
        SELECT delivery_started_at
        FROM actions
        WHERE id = 'processing-action'
      `).get()).toEqual({ delivery_started_at: '2026-01-01 00:00:00' });
      db.close();
    });
  });
});
