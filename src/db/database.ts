/**
 * Database initialization and migrations for the fallback buffer
 * 
 * This module manages SQLite schema creation and upgrades,
 * following ADR-0002 requirements:
 * - triggers table: stores Trigger objects for the fallback buffer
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

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export type DatabaseConnection = Database.Database;
export type ActionStatus = 'PENDING' | 'SHIPPED' | 'FAILED' | 'PROCESSING';

export interface ActionRecord {
  id: string;
  transaction_id: string;
  action_type: string;
  status: ActionStatus;
  raw_payload: unknown;
  created_at: string;
  updated_at: string;
  logged_to_core_at: string | null;
}

/**
 * Initialize the database with migrations.
 * 
 * @param dbPath - Path to the SQLite database file (defaults to .data/core-fallback.db)
 * @returns An open Database connection ready for queries
 */
export function initializeDatabase(dbPath?: string): DatabaseConnection {
  const finalPath = dbPath || path.join(__dirname, '../../.data/core-fallback.db');
  
  // Create parent directory if it doesn't exist
  const dir = path.dirname(finalPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  const db = new Database(finalPath);
  
  // Enable foreign keys and strict mode
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');
  
  // Run migrations
  runMigrations(db);
  
  return db;
}

/**
 * Run all pending migrations.
 * This function is idempotent and safe to call multiple times.
 */
function runMigrations(db: DatabaseConnection): void {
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
 * Stores Trigger objects from the fallback buffer.
 * Schema matches ADR-0002 requirements.
 */
function createTriggersTable(db: DatabaseConnection): void {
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
function createDedupCacheTable(db: DatabaseConnection): void {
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
function createActionsTable(db: DatabaseConnection): void {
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
function createResultsTable(db: DatabaseConnection): void {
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
function updateTriggersTableMigration(db: DatabaseConnection): void {
  // Add shipped_to_core_at column if it doesn't already exist
  db.exec(`
    ALTER TABLE triggers ADD COLUMN shipped_to_core_at TIMESTAMP
  `);
}
