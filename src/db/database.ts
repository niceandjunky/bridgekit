/**
 * Database initialization and migrations for the authoritative APP Database.
 * 
 * This module manages SQLite schema creation and upgrades,
 * following ADR-0002 requirements:
 * - triggers table: stores authoritative Trigger objects
 * - dedup_cache table: stores recently seen event IDs for deduplication
 * 
 * All migrations are idempotent; they can be run multiple times
 * without data loss or errors.
 */

import Database from 'better-sqlite3';
import path from 'path';
import { fileURLToPath } from 'url';
import fs from 'fs';
import { migrateActionsStatus } from './migrations/006_add_actions_status.js';
import { migrateActionsUpdatedAt } from './migrations/007_add_actions_updated_at.js';
import { migratePluggableArchitectureTables } from './migrations/008_add_pluggable_architecture_tables.js';
import { enforceMappedIdentityUniqueness } from './migrations/009_enforce_mapped_identity_uniqueness.js';
import { migrateCanonicalTarTables } from './migrations/010_canonical_tar_action_results.js';
import { addTriggerProcessingClaim } from './migrations/011_trigger_processing_claim.js';
import { removeShippingMetadata } from './migrations/012_remove_shipping_metadata.js';
import { separateProcessingAndDelivery } from './migrations/013_separate_processing_and_delivery.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export interface PersistenceRunResult {
  changes: number;
  lastInsertRowid: number | bigint;
}

export interface PersistenceStatement {
  run(...parameters: unknown[]): PersistenceRunResult;
  get(...parameters: unknown[]): unknown;
  all(...parameters: unknown[]): unknown[];
}

export interface AppPersistence {
  readonly driver: 'sqlite';
  readonly open: boolean;
  prepare(sql: string): PersistenceStatement;
  transaction<T>(operation: () => T): () => T;
  exec(sql: string): this;
  pragma(statement: string, options?: { simple?: boolean }): unknown;
  checkHealth(): void;
  close(): void;
}

export type DatabaseConnection = AppPersistence;

export interface AppPersistenceOptions {
  driver: 'sqlite' | 'postgres' | 'mysql' | 'mariadb';
  connection: string;
}
export type ActionStatus = 'PENDING' | 'PROCESSING' | 'SUCCESS' | 'FAILED';

export interface ActionRecord {
  id: string;
  transaction_id: string;
  action_index: number;
  target_system: string | null;
  transformed_payload: unknown;
  status: ActionStatus;
  created_at: string;
  updated_at: string;
}

export interface SystemRecord {
  id: string;
  name: string;
  type: string;
  enabled: number;
  created_at: string;
}

export interface EntityRecord {
  id: string;
  name: string;
  zod_schema: unknown;
  created_at: string;
}

export type MappingState =
  | 'UNMAPPED'
  | 'PENDING_MANUAL_REVIEW'
  | 'MAPPED'
  | 'ARCHIVED';

export interface MappingRecord {
  id: string;
  entity_id: string;
  system_id: string;
  internal_id: string;
  external_id: string;
  identifier: string | null;
  state: MappingState;
  created_at: string;
  updated_at: string;
}

export type ReconciliationState =
  | 'UNMAPPED'
  | 'PENDING_MANUAL_REVIEW'
  | 'MAPPED';

export interface SyncLogRecord {
  id: string;
  system_id: string;
  entity_id: string;
  external_id: string;
  identifier: string | null;
  payload: unknown;
  sync_run_id: string;
  reconciliation_state: ReconciliationState;
  reconciled_at: string | null;
  created_at: string;
}

export type PollingRunStatus = 'RUNNING' | 'SUCCESS' | 'PARTIAL' | 'FAILED';

export interface PollingRunRecord {
  id: string;
  system_id: string;
  entity_id: string | null;
  started_at: string;
  completed_at: string | null;
  record_count: number;
  error_message: string | null;
  status: PollingRunStatus;
}

export type ReconciliationRunStatus = 'RUNNING' | 'SUCCESS' | 'PARTIAL';

export interface ReconciliationRunRecord {
  id: string;
  source_system_id: string;
  target_system_id: string;
  entity_id: string;
  started_at: string;
  completed_at: string | null;
  matched_count: number;
  unmapped_count: number;
  pending_manual_review_count: number;
  status: ReconciliationRunStatus;
  policy_satisfied: number | null;
  status_message: string | null;
}

/**
 * Initialize the database with migrations.
 * 
 * @param dbPath - Path to the SQLite database file (defaults to .data/app.db)
 * @returns An open Database connection ready for queries
 */
export function initializeDatabase(dbPath?: string): AppPersistence {
  const finalPath = dbPath || path.join(__dirname, '../../.data/app.db');
  
  // Create parent directory if it doesn't exist
  const dir = path.dirname(finalPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  const db = new Database(finalPath);
  
  // Enable foreign keys and strict mode
  db.pragma('journal_mode = WAL');
  db.pragma('busy_timeout = 5000');
  db.pragma('synchronous = NORMAL');
  db.pragma('foreign_keys = ON');
  
  // Run migrations
  runMigrations(db);
  
  return new SqliteAppPersistence(db);
}

export function initializeAppPersistence(
  options: AppPersistenceOptions,
): AppPersistence {
  if (options.driver !== 'sqlite') {
    throw new Error(
      `APP Database driver ${options.driver} is Planned; the only Current driver is sqlite`,
    );
  }
  return initializeDatabase(options.connection);
}

export function checkAppPersistenceHealth(
  persistence: AppPersistence,
): void {
  if (typeof persistence.checkHealth === 'function') {
    persistence.checkHealth();
    return;
  }
  persistence.prepare('SELECT 1').get();
}

class SqliteAppPersistence implements AppPersistence {
  public readonly driver = 'sqlite';

  public constructor(private readonly database: Database.Database) {}

  public get open(): boolean {
    return this.database.open;
  }

  public prepare(sql: string): PersistenceStatement {
    const statement = this.database.prepare(sql);
    return {
      run: (...parameters) => statement.run(...parameters),
      get: (...parameters) => statement.get(...parameters),
      all: (...parameters) => statement.all(...parameters),
    };
  }

  public transaction<T>(operation: () => T): () => T {
    return this.database.transaction(operation);
  }

  public exec(sql: string): this {
    this.database.exec(sql);
    return this;
  }

  public pragma(
    statement: string,
    options?: { simple?: boolean },
  ): unknown {
    return this.database.pragma(statement, options);
  }

  public checkHealth(): void {
    this.database.prepare('SELECT 1').get();
  }

  public close(): void {
    this.database.close();
  }
}

/**
 * Run all pending migrations.
 * This function is idempotent and safe to call multiple times.
 */
function runMigrations(db: Database.Database): void {
  // Create a schema version table if it doesn't exist
  db.exec(`
    CREATE TABLE IF NOT EXISTS _schema_version (
      version INTEGER PRIMARY KEY,
      applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);

  // Run all migrations in order
  const migrations = [
    { version: 1, name: 'Create triggers table', fn: createTriggersTable },
    { version: 2, name: 'Create dedup_cache table', fn: createDedupCacheTable },
    { version: 3, name: 'Create actions table', fn: createActionsTable },
    { version: 4, name: 'Create results table', fn: createResultsTable },
    { version: 5, name: 'Update triggers table with shipped_to_core_at', fn: updateTriggersTableMigration },
    { version: 6, name: 'Add action processing status', fn: migrateActionsStatus },
    { version: 7, name: 'Add action updated timestamp', fn: migrateActionsUpdatedAt },
    { version: 8, name: 'Add pluggable architecture tables', fn: migratePluggableArchitectureTables },
    { version: 9, name: 'Enforce mapped identity uniqueness', fn: enforceMappedIdentityUniqueness },
    { version: 10, name: 'Canonical TAR action and result tables', fn: migrateCanonicalTarTables },
    { version: 11, name: 'Trigger processing claim timestamp', fn: addTriggerProcessingClaim },
    { version: 12, name: 'Remove Core shipping metadata', fn: removeShippingMetadata },
    {
      version: 13,
      name: 'Separate Trigger Processing and Action Delivery state',
      fn: separateProcessingAndDelivery,
    },
  ];

  for (const migration of migrations) {
    const applied = db
      .prepare('SELECT version FROM _schema_version WHERE version = ?')
      .get(migration.version);

    if (!applied) {
      migration.fn(db);
      db.prepare('INSERT INTO _schema_version (version) VALUES (?)').run(migration.version);
    }
  }
}

/**
 * Migration 1: Create triggers table
 * 
 * Stores authoritative Trigger objects.
 * Schema matches ADR-0002 requirements.
 */
function createTriggersTable(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS triggers (
      id TEXT PRIMARY KEY,
      source_system TEXT NOT NULL,
      event_type TEXT NOT NULL,
      source_id TEXT NOT NULL,
      raw_payload JSON NOT NULL,
      idempotency_key TEXT UNIQUE,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      logged_to_core_at TIMESTAMP,
      status TEXT DEFAULT 'pending',
      UNIQUE(source_system, source_id)
    )
  `);

  // Create indexes for efficient querying
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_triggers_source_created 
      ON triggers(source_system, created_at)
  `);

  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_triggers_status 
      ON triggers(status)
  `);
}

/**
 * Migration 2: Create dedup_cache table
 * 
 * Stores recently seen event IDs for deduplication.
 * 24-hour TTL is enforced by the application layer.
 * Schema matches ADR-0002 requirements.
 */
function createDedupCacheTable(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS dedup_cache (
      source_system TEXT NOT NULL,
      source_id TEXT NOT NULL,
      seen_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (source_system, source_id)
    )
  `);

  // Create index for efficient TTL-based cleanup
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_dedup_cache_seen_at 
      ON dedup_cache(seen_at)
  `);
}

/**
 * Migration 3: Create actions table
 * 
 * Stores Action objects from the TAR logging chain.
 * TAR sequence: Trigger -> Action -> Result
 */
function createActionsTable(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS actions (
      id TEXT PRIMARY KEY,
      transaction_id TEXT NOT NULL UNIQUE,
      action_type TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'PENDING',
      raw_payload JSON,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      logged_to_core_at TIMESTAMP,
      FOREIGN KEY (transaction_id) REFERENCES triggers(id)
    )
  `);

  // Create indexes for efficient querying
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_actions_transaction_id 
      ON actions(transaction_id)
  `);

  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_actions_status 
      ON actions(status)
  `);
}

/**
 * Migration 4: Create results table
 * 
 * Stores Result objects from the TAR logging chain.
 * TAR sequence: Trigger -> Action -> Result
 */
function createResultsTable(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS results (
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
  `);

  // Create indexes for efficient querying
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_results_transaction_id 
      ON results(transaction_id)
  `);

  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_results_status 
      ON results(status)
  `);
}

/**
 * Migration 5: Update triggers table with shipped_to_core_at column
 * 
 * Adds the shipped_to_core_at column to the triggers table to track
 * when triggers are shipped to Core MCP. This replaces the previously
 * named logged_to_core_at column for consistency with the Core MCP API.
 * 
 * This migration is idempotent and safe to run on existing databases.
 */
function updateTriggersTableMigration(db: Database.Database): void {
  const columns = db.prepare('PRAGMA table_info(triggers)').all() as Array<{
    name: string;
  }>;

  if (!columns.some((column) => column.name === 'shipped_to_core_at')) {
    db.exec(`
      ALTER TABLE triggers ADD COLUMN shipped_to_core_at TIMESTAMP
    `);
  }
}
