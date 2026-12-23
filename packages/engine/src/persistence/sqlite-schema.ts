// SPDX-License-Identifier: Apache-2.0
import { migrateActionsStatus } from './migrations/006_add_actions_status.js';
import { migrateActionsUpdatedAt } from './migrations/007_add_actions_updated_at.js';
import { migratePluggableArchitectureTables } from './migrations/008_add_pluggable_architecture_tables.js';
import { enforceMappedIdentityUniqueness } from './migrations/009_enforce_mapped_identity_uniqueness.js';
import { migrateCanonicalTarTables } from './migrations/010_canonical_tar_action_results.js';
import { addTriggerProcessingClaim } from './migrations/011_trigger_processing_claim.js';
import { removeShippingMetadata } from './migrations/012_remove_shipping_metadata.js';
import { separateProcessingAndDelivery } from './migrations/013_separate_processing_and_delivery.js';
import { migratePollAndSync } from './migrations/014_poll_and_sync.js';
import { migrateSyncSchedules } from './migrations/015_sync_schedules.js';
import { migrateSyncBootstrap } from './migrations/016_sync_bootstrap.js';
import { migrateSyncBootstrapReview } from './migrations/017_sync_bootstrap_review.js';
import { migrateSyncBootstrapDelivery } from './migrations/019_sync_bootstrap_delivery.js';
import { addActionDependencies } from './migrations/020_action_dependencies.js';
import { migrateSyncGenerations } from './migrations/021_sync_generations.js';
import {
  migrateSyncScheduleBootstrapPolicy,
} from './migrations/022_sync_schedule_bootstrap_policy.js';
import {
  migrateSyncScheduleRevision,
} from './migrations/023_sync_schedule_revision.js';
import {
  migrateSyncBootstrapAwaitingStart,
} from './migrations/024_sync_bootstrap_awaiting_start.js';
import {
  migrateTriggerTtlDeduplication,
} from './migrations/025_ttl_trigger_deduplication.js';
import {
  addActionRetryDeadlines,
} from './migrations/026_action_retry_deadlines.js';
import {
  completeRetryMetadataPersistence,
} from './migrations/027_retry_metadata_and_poll_pages.js';
import type { SqliteDatabase } from './sqlite-shared.js';

export function initializeSqliteSchema(
  db: SqliteDatabase,
): void {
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
    {
      version: 15,
      name: 'Require published polling snapshots',
      fn: migratePollAndSync,
    },
    {
      version: 16,
      name: 'Persist Sync Schedules and Runs',
      fn: migrateSyncSchedules,
    },
    {
      version: 17,
      name: 'Persist Sync Bootstrap state and reports',
      fn: migrateSyncBootstrap,
    },
    {
      version: 18,
      name: 'Persist Sync Bootstrap review evidence and decisions',
      fn: migrateSyncBootstrapReview,
    },
    {
      version: 19,
      name: 'Persist Sync Bootstrap delivery state',
      fn: migrateSyncBootstrapDelivery,
    },
    {
      version: 20,
      name: 'Persist Action delivery dependencies',
      fn: addActionDependencies,
    },
    {
      version: 21,
      name: 'Persist Desired State generations',
      fn: migrateSyncGenerations,
    },
    {
      version: 22,
      name: 'Persist Sync Schedule Bootstrap Policy',
      fn: migrateSyncScheduleBootstrapPolicy,
    },
    {
      version: 23,
      name: 'Persist Sync Schedule revision',
      fn: migrateSyncScheduleRevision,
    },
    {
      version: 24,
      name: 'Persist awaiting Sync Bootstrap starts',
      fn: migrateSyncBootstrapAwaitingStart,
    },
    {
      version: 25,
      name: 'Use TTL cache for Trigger deduplication',
      fn: migrateTriggerTtlDeduplication,
    },
    {
      version: 26,
      name: 'Persist Action retry deadlines',
      fn: addActionRetryDeadlines,
    },
    {
      version: 27,
      name: 'Complete retry metadata and Polling page persistence',
      fn: completeRetryMetadataPersistence,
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
function createTriggersTable(db: SqliteDatabase): void {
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
function createDedupCacheTable(db: SqliteDatabase): void {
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
function createActionsTable(db: SqliteDatabase): void {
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
function createResultsTable(db: SqliteDatabase): void {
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
function updateTriggersTableMigration(db: SqliteDatabase): void {
  const columns = db.prepare('PRAGMA table_info(triggers)').all() as Array<{
    name: string;
  }>;

  if (!columns.some((column) => column.name === 'shipped_to_core_at')) {
    db.exec(`
      ALTER TABLE triggers ADD COLUMN shipped_to_core_at TIMESTAMP
    `);
  }
}
