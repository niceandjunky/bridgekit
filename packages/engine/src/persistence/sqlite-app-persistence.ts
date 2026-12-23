// SPDX-License-Identifier: Apache-2.0
import Database from 'better-sqlite3';
import path from 'path';
import {
  fileURLToPath
} from 'url';
import fs from 'fs';
import type {
  DatabaseConnectionPort
} from '../domain/database-connection-port.js';
import type {
  SyncPersistenceContributionContext,
} from '../contracts/sync-persistence.js';
import {
  SyncBootstrapInspectionError
} from '../contracts/sync-persistence.js';
import type {
  ContractRegistry
} from '../contracts/host-contribution.js';
import {
  emptyAsyncEntityPersistenceContribution,
  type AsyncEntityPersistenceContribution
} from '../contracts/entity-persistence.js';
import type {
  AppPersistence,
  AppPersistenceOptions,
  AsyncAppPersistence,
  AsyncAppPersistenceSession,
  OpenedSyncPersistence,
  PersistenceStatement,
  SyncPersistenceContributionsProvider,
} from './app-persistence-contract.js';
import type {
  EngineMappingState,
} from './engine-identity-state.js';
import {
  initializeSqliteSchema
} from './sqlite-schema.js';
import { SqliteAppPersistence } from './sqlite-sync-persistence-storage.js';
import type { SqliteDatabase } from './sqlite-shared.js';
import {
  SessionAppPersistence,
  SqliteAsyncAppPersistenceSession,
  isDatabaseConnection,
} from './sqlite-session.js';

export type {
  ActionDefinition,
  AppPersistence,
  AppPersistenceOptions,
  AsyncAppPersistence,
  AsyncAppPersistenceSession,
  AsyncAppPersistenceSessionFactory,
  AsyncAppPersistenceTransaction,
  AsyncPersistenceModule,
  CompleteSyncClaimCommand,
  DeliveryAttemptRecord,
  OpenedSyncPersistence,
  OpenSyncPersistenceOptions,
  PendingAction,
  PendingTrigger,
  PersistenceRunResult,
  PersistenceStatement,
  SetSyncProcessPhaseCommand,
  StoredResult,
  SyncObservability,
  SyncPersistenceContributionsProvider,
  TarPersistence,
} from './app-persistence-contract.js';
export { TriggerLogError } from './app-persistence-contract.js';

export type { SqliteDatabase } from './sqlite-shared.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export interface DatabaseConnection
  extends AppPersistence, DatabaseConnectionPort {
  readonly syncContext: SyncPersistenceContributionContext;
  prepare(sql: string): PersistenceStatement;
  transaction<T>(operation: () => T): () => T;
  exec(sql: string): this;
  pragma(statement: string, options?: { simple?: boolean }): unknown;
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

export interface PersistedSystemRecord {
  id: string;
  name: string;
  type: string;
  enabled: number;
  created_at: string;
}

export interface PersistedEntityRecord {
  id: string;
  name: string;
  zod_schema: unknown;
  created_at: string;
}

export type MappingState = EngineMappingState;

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
export function initializeDatabase(
  dbPath?: string,
  contractRegistry?: ContractRegistry,
  entityPersistence: AsyncEntityPersistenceContribution =
    emptyAsyncEntityPersistenceContribution,
  syncContributions: SyncPersistenceContributionsProvider = {},
): DatabaseConnection {
  const finalPath = dbPath || path.join(__dirname, '../../../.data/app.db');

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

  try {
    initializeSqliteSchema(
      db,
    );
  } catch (error) {
    db.close();
    throw error;
  }

  return new SqliteAppPersistence(
    db,
    entityPersistence,
    syncContributions,
  );
}

export function createSqliteRuntime(
  dbPath?: string,
  contractRegistry?: ContractRegistry,
  entityPersistence: AsyncEntityPersistenceContribution =
    emptyAsyncEntityPersistenceContribution,
  syncContributions: SyncPersistenceContributionsProvider = {},
): DatabaseConnectionPort {
  return initializeDatabase(
    dbPath,
    contractRegistry,
    entityPersistence,
    syncContributions,
  );
}

export function createAsyncAppPersistence(
  session: AsyncAppPersistenceSession,
  persistence: AppPersistence,
): AsyncAppPersistence {
  if (session.dialect !== persistence.driver) {
    throw new Error(
      `APP Database session dialect ${session.dialect} does not match ` +
        `persistence driver ${persistence.driver}`,
    );
  }
  return new SessionAppPersistence(session, persistence);
}

export function createSqliteAsyncAppPersistence(
  persistence: DatabaseConnection,
): AsyncAppPersistence {
  const asynchronous = createAsyncAppPersistence(
    new SqliteAsyncAppPersistenceSession(persistence),
    persistence,
  );
  return Object.assign(asynchronous, {
    prepare: persistence.prepare.bind(persistence),
    pragma: persistence.pragma.bind(persistence),
  });
}

export async function openSqliteAsyncAppPersistence(
  options: AppPersistenceOptions,
  contractRegistry?: ContractRegistry,
): Promise<AsyncAppPersistence & {
  readonly connection: DatabaseConnection;
}> {
  const entityPersistence =
    options.entityPersistence ?? emptyAsyncEntityPersistenceContribution;
  const runtime = createSqliteRuntime(
    options.connection,
    contractRegistry,
    entityPersistence,
    options.syncContributions,
  );
  if (!isDatabaseConnection(runtime)) {
    throw new Error(
      'SQLite runtime does not provide synchronous SQLite persistence',
    );
  }
  const persistence = runtime;
  const asynchronous = createSqliteAsyncAppPersistence(persistence);
  try {
    await asynchronous.migrate(entityPersistence, contractRegistry);
    return Object.assign(asynchronous, { connection: persistence });
  } catch (error) {
    await asynchronous.close();
    throw error;
  }
}

function inspectionErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function openReadOnlySqliteSyncPersistence(
  connection: string,
): OpenedSyncPersistence {
  let database: SqliteDatabase;
  try {
    database = new Database(connection, {
      readonly: true,
      fileMustExist: true,
    });
  } catch (error) {
    throw new SyncBootstrapInspectionError(
      `Unable to open the APP Database at ${connection}: ` +
        inspectionErrorMessage(error),
    );
  }
  const persistence = new SqliteAppPersistence(database);
  return Object.assign(persistence.sync, {
    close: async () => persistence.close(),
  });
}
