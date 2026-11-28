// SPDX-License-Identifier: Apache-2.0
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
import { randomUUID } from 'crypto';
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
import type { ContractRegistry } from '../systems/contracts/types.js';
import { getPersonEmployeeRegistry } from '../systems/contracts/person-employee.registry.js';
import {
  runEntityPersistenceMigrations,
  type EntityPersistenceContribution,
} from '../engine/contracts/entity-persistence.js';
import {
  personEmployeeEntityPersistence,
} from '../systems/app/entity-persistence.js';
import { SqliteTarRepository } from './sqlite-tar-repository.js';

type WithoutDatabase<F> = F extends (
  database: Database.Database,
  ...arguments_: infer Arguments
) => infer Result
  ? (...arguments_: Arguments) => Result
  : never;

export type TarPersistence = {
  [Method in keyof SqliteTarRepository]:
    WithoutDatabase<SqliteTarRepository[Method]>;
};

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function identityConstraintViolation(message: string): Error & { code: string } {
  return Object.assign(new Error(message), {
    code: 'SQLITE_CONSTRAINT_IDENTITY',
  });
}

export interface PersistenceRunResult {
  changes: number;
  lastInsertRowid: number | bigint;
}

export interface PersistenceStatement {
  run(...parameters: unknown[]): PersistenceRunResult;
  get(...parameters: unknown[]): unknown;
  all(...parameters: unknown[]): unknown[];
}

export interface PersistedSyncLog {
  id: string;
  system_id: string;
  external_id: string;
  identifier: string | null;
  payload: string;
}

export interface ReconciliationMappingUpdate {
  log: PersistedSyncLog;
  internalId: string;
  state: ReconciliationState;
}

export interface PollingRecord {
  id: string;
  externalId: string;
  identifier: string | null;
  payload: unknown;
}

export interface PersonProjection {
  readonly firstName?: string | null;
  readonly lastName?: string | null;
  readonly email?: string | null;
}

export interface CanonicalPerson extends Required<PersonProjection> {
  readonly id: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly deletedAt: string | null;
}

export interface EmployeeProjection {
  readonly personId: string;
  readonly managerEmployeeId?: string | null;
}

export interface CanonicalEmployee {
  readonly id: string;
  readonly personId: string;
  readonly managerEmployeeId: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly deletedAt: string | null;
}

interface PersonRow {
  id: string;
  first_name: string | null;
  last_name: string | null;
  email: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

interface EmployeeRow {
  id: string;
  person_id: string;
  manager_employee_id: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface AppPersistence {
  readonly driver: 'sqlite';
  readonly open: boolean;
  readonly tar: TarPersistence;
  transaction<T>(operation: () => T): () => T;
  resolveCanonicalIdentity(
    entityId: string,
    systemId: string,
    externalId: string,
  ): string | undefined;
  resolveMapping(
    entityId: string,
    internalId: string,
    targetSystem: string,
  ): string | undefined;
  replaceMapping(
    entityId: string,
    internalId: string,
    targetSystem: string,
    externalId: string,
  ): void;
  archiveMapping(
    entityId: string,
    internalId: string,
    targetSystem: string,
  ): void;
  archiveMappingByExternalId(
    entityId: string,
    targetSystem: string,
    externalId: string,
  ): void;
  createPerson(projection: PersonProjection): CanonicalPerson;
  loadPerson(id: string): CanonicalPerson | null;
  updatePersonProjection(id: string, projection: PersonProjection): void;
  createEmployee(projection: EmployeeProjection): CanonicalEmployee;
  loadEmployee(id: string): CanonicalEmployee | null;
  updateEmployeeProjection(
    id: string,
    projection: Partial<EmployeeProjection>,
  ): void;
  softDeletePerson(id: string): void;
  softDeleteEmployee(id: string): void;
  isDuplicate(sourceSystem: string, sourceId: string, ttlMs: number): boolean;
  cacheEvent(sourceSystem: string, sourceId: string): void;
  deleteExpiredRecords(retentionDays: number): number;
  ensurePollingEntities(): void;
  beginPollingRun(
    pollingRunId: string,
    systemId: string,
    entityId: string,
  ): void;
  completePollingRun(
    pollingRunId: string,
    systemId: string,
    entityId: string,
    syncRunId: string,
    records: readonly PollingRecord[],
  ): void;
  failPollingRun(pollingRunId: string, message: string): void;
  beginReconciliationRun(
    runId: string,
    sourceSystemId: string,
    targetSystemId: string,
    entityId: string,
  ): void;
  listLatestSyncLogs(systemId: string, entityId: string): PersistedSyncLog[];
  findReconciliationIdentity(
    entityId: string,
    log: PersistedSyncLog,
    state: ReconciliationState | 'ACTIVE',
  ): string | undefined;
  upsertReconciliationMapping(
    entityId: string,
    mapping: ReconciliationMappingUpdate,
  ): void;
  archiveSupersededReconciliationMappings(
    entityId: string,
    logs: readonly PersistedSyncLog[],
    desiredMappings: ReadonlyMap<string, readonly ReconciliationMappingUpdate[]>,
    outcomes: ReadonlyMap<string, ReconciliationState>,
  ): void;
  countExclusiveMappingViolations(entityId: string): number;
  hasOtherMappedExternalRecord(
    entityId: string,
    log: PersistedSyncLog,
    internalId: string,
  ): boolean;
  markSyncLogsState(
    logs: readonly PersistedSyncLog[],
    state: ReconciliationState,
  ): void;
  completeReconciliationRun(
    runId: string,
    result: {
      matchedCount: number;
      unmappedCount: number;
      pendingManualReviewCount: number;
      status: 'SUCCESS' | 'PARTIAL';
      policySatisfied: boolean;
    },
  ): void;
  failReconciliationRun(runId: string, message: string): void;
  checkHealth(): void;
  close(): void;
}

export interface DatabaseConnection extends AppPersistence {
  prepare(sql: string): PersistenceStatement;
  transaction<T>(operation: () => T): () => T;
  exec(sql: string): this;
  pragma(statement: string, options?: { simple?: boolean }): unknown;
}

export interface AppPersistenceOptions {
  driver: 'sqlite' | 'postgres' | 'mysql' | 'mariadb';
  connection: string;
  entityPersistence?: EntityPersistenceContribution;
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
export function initializeDatabase(
  dbPath?: string,
  contractRegistry: ContractRegistry = getPersonEmployeeRegistry(),
  entityPersistence: EntityPersistenceContribution =
    personEmployeeEntityPersistence,
): DatabaseConnection {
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
  
  try {
    runMigrations(db, contractRegistry, entityPersistence);
  } catch (error) {
    db.close();
    throw error;
  }
  
  return new SqliteAppPersistence(db);
}

export function initializeAppPersistence(
  options: AppPersistenceOptions,
  contractRegistry: ContractRegistry = getPersonEmployeeRegistry(),
): AppPersistence {
  if (options.driver !== 'sqlite') {
    throw new Error(
      `APP Database driver ${options.driver} is Planned; the only Current driver is sqlite`,
    );
  }
  return initializeDatabase(
    options.connection,
    contractRegistry,
    options.entityPersistence,
  );
}

export function checkAppPersistenceHealth(
  persistence: AppPersistence,
): void {
  if (typeof persistence.checkHealth === 'function') {
    persistence.checkHealth();
    return;
  }
  const legacy = persistence as AppPersistence & {
    prepare?: (sql: string) => { get(): unknown };
  };
  if (legacy.prepare) {
    legacy.prepare('SELECT 1').get();
    return;
  }
  throw new Error('APP persistence health check is not implemented');
}

class SqliteAppPersistence implements AppPersistence {
  public readonly driver = 'sqlite';
  public readonly tar: TarPersistence;

  public constructor(private readonly database: Database.Database) {
    const repository = new SqliteTarRepository();
    this.tar = {
      listPendingTriggers: (staleBefore, limit) =>
        repository.listPendingTriggers(database, staleBefore, limit),
      loadResult: (transactionId, actionIndex) =>
        repository.loadResult(database, transactionId, actionIndex),
      logActionSet: (transactionId, actions) =>
        repository.logActionSet(database, transactionId, actions),
      logTrigger: (
        transactionId,
        sourceSystem,
        eventType,
        sourceId,
        rawPayload,
      ) => repository.logTrigger(
        database,
        transactionId,
        sourceSystem,
        eventType,
        sourceId,
        rawPayload,
      ),
      logAction: (
        transactionId,
        actionIndex,
        targetSystem,
        transformedPayload,
        operation,
        targetId,
        mappingIntent,
      ) => repository.logAction(
        database,
        transactionId,
        actionIndex,
        targetSystem,
        transformedPayload,
        operation,
        targetId,
        mappingIntent,
      ),
      listPendingActions: (staleBefore, limit) =>
        repository.listPendingActions(database, staleBefore, limit),
      claimAction: (actionId, staleBefore) =>
        repository.claimAction(database, actionId, staleBefore),
      loadAction: (actionId) => repository.loadAction(database, actionId),
      recordDeliveryAttempt: (record) =>
        repository.recordDeliveryAttempt(database, record),
      markActionDeliveryExhausted: (action) =>
        repository.markActionDeliveryExhausted(database, action),
      logResult: (
        transactionId,
        actionIndex,
        httpStatus,
        responsePayload,
        status,
        message,
      ) => repository.logResult(
        database,
        transactionId,
        actionIndex,
        httpStatus,
        responsePayload,
        status,
        message,
      ),
      updateActionStatus: (transactionId, actionIndex, status) =>
        repository.updateActionStatus(
          database,
          transactionId,
          actionIndex,
          status,
        ),
      claimTrigger: (transactionId, staleBefore) =>
        repository.claimTrigger(database, transactionId, staleBefore),
      updateTriggerStatus: (transactionId, status, error) =>
        repository.updateTriggerStatus(
          database,
          transactionId,
          status,
          error,
        ),
    };
  }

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

  public resolveMapping(
    entityId: string,
    internalId: string,
    targetSystem: string,
  ): string | undefined {
    const mapping = this.database.prepare(`
      SELECT target.external_id
      FROM mappings AS source
      INNER JOIN mappings AS target
        ON target.entity_id = source.entity_id
        AND target.internal_id = source.internal_id
        AND target.system_id = ?
        AND target.state = 'MAPPED'
      WHERE source.entity_id = ?
        AND (source.internal_id = ? OR source.external_id = ?)
        AND source.state = 'MAPPED'
      LIMIT 1
    `).get(
      targetSystem,
      entityId,
      internalId,
      internalId,
    ) as { external_id: string } | undefined;
    return mapping?.external_id;
  }

  public resolveCanonicalIdentity(
    entityId: string,
    systemId: string,
    externalId: string,
  ): string | undefined {
    const mapping = this.database.prepare(`
      SELECT internal_id
      FROM mappings
      WHERE entity_id = ?
        AND system_id IN (?, 'system-' || ?)
        AND external_id = ?
        AND state = 'MAPPED'
      LIMIT 1
    `).get(entityId, systemId, systemId, externalId) as {
      internal_id: string;
    } | undefined;
    return mapping?.internal_id;
  }

  public replaceMapping(
    entityId: string,
    internalId: string,
    targetSystem: string,
    externalId: string,
  ): void {
    this.database.transaction(() => {
      const activeMappings = this.database.prepare(`
        SELECT id, internal_id, external_id
        FROM mappings
        WHERE entity_id = ?
          AND system_id = ?
          AND (internal_id = ? OR external_id = ?)
          AND state = 'MAPPED'
      `).all(entityId, targetSystem, internalId, externalId) as Array<{
        id: string;
        internal_id: string;
        external_id: string;
      }>;
      if (activeMappings.some((active) =>
        active.internal_id === internalId && active.external_id === externalId,
      )) {
        return;
      }
      if (activeMappings.length > 0) {
        const archive = this.database.prepare(`
          UPDATE mappings
          SET
            state = 'ARCHIVED',
            updated_at = CURRENT_TIMESTAMP,
            archived_at = CURRENT_TIMESTAMP
          WHERE id = ?
        `);
        for (const active of activeMappings) {
          archive.run(active.id);
        }
      }
      this.database.prepare(`
        INSERT INTO mappings (
          id, entity_id, system_id, internal_id, external_id, state
        ) VALUES (?, ?, ?, ?, ?, 'MAPPED')
      `).run(randomUUID(), entityId, targetSystem, internalId, externalId);
    })();
  }

  public archiveMapping(
    entityId: string,
    internalId: string,
    targetSystem: string,
  ): void {
    this.database.prepare(`
      UPDATE mappings
      SET
        state = 'ARCHIVED',
        updated_at = CURRENT_TIMESTAMP,
        archived_at = CURRENT_TIMESTAMP
      WHERE entity_id = ?
        AND system_id = ?
        AND internal_id = ?
        AND state = 'MAPPED'
    `).run(entityId, targetSystem, internalId);
  }

  public archiveMappingByExternalId(
    entityId: string,
    targetSystem: string,
    externalId: string,
  ): void {
    this.database.prepare(`
        UPDATE mappings
        SET
          state = 'ARCHIVED',
          updated_at = CURRENT_TIMESTAMP,
          archived_at = CURRENT_TIMESTAMP
        WHERE entity_id = ?
          AND system_id = ?
          AND external_id = ?
          AND state = 'MAPPED'
    `).run(entityId, targetSystem, externalId);
  }

  public createPerson(projection: PersonProjection): CanonicalPerson {
    const id = randomUUID();
    this.database.prepare(`
      INSERT INTO people (
        id, first_name, last_name, email
      ) VALUES (?, ?, ?, ?)
    `).run(
      id,
      projection.firstName ?? null,
      projection.lastName ?? null,
      projection.email ?? null,
    );
    const person = this.loadPerson(id);
    if (person === null) {
      throw new Error(`Created Person ${id} could not be loaded`);
    }
    return person;
  }

  public loadPerson(id: string): CanonicalPerson | null {
    const row = this.database.prepare(`
      SELECT
        id, first_name, last_name, email,
        created_at, updated_at, deleted_at
      FROM people
      WHERE id = ?
    `).get(id) as PersonRow | undefined;
    return row === undefined ? null : {
      id: row.id,
      firstName: row.first_name,
      lastName: row.last_name,
      email: row.email,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      deletedAt: row.deleted_at,
    };
  }

  public updatePersonProjection(id: string, projection: PersonProjection): void {
    const updated = this.database.prepare(`
      UPDATE people
      SET
        first_name = CASE WHEN ? = 1 THEN ? ELSE first_name END,
        last_name = CASE WHEN ? = 1 THEN ? ELSE last_name END,
        email = CASE WHEN ? = 1 THEN ? ELSE email END,
        updated_at = CURRENT_TIMESTAMP
      WHERE id = ? AND deleted_at IS NULL
    `).run(
      'firstName' in projection ? 1 : 0,
      projection.firstName ?? null,
      'lastName' in projection ? 1 : 0,
      projection.lastName ?? null,
      'email' in projection ? 1 : 0,
      projection.email ?? null,
      id,
    );
    if (updated.changes === 0) {
      throw new Error(`Active Person ${id} was not found`);
    }
  }

  public createEmployee(projection: EmployeeProjection): CanonicalEmployee {
    this.assertActivePerson(projection.personId);
    if (
      projection.managerEmployeeId !== undefined &&
      projection.managerEmployeeId !== null
    ) {
      this.assertActiveEmployee(projection.managerEmployeeId);
    }
    const id = randomUUID();
    this.database.prepare(`
      INSERT INTO employees (
        id, person_id, manager_employee_id
      ) VALUES (?, ?, ?)
    `).run(id, projection.personId, projection.managerEmployeeId ?? null);
    const employee = this.loadEmployee(id);
    if (employee === null) {
      throw new Error(`Created Employee ${id} could not be loaded`);
    }
    return employee;
  }

  public loadEmployee(id: string): CanonicalEmployee | null {
    const row = this.database.prepare(`
      SELECT
        id, person_id, manager_employee_id,
        created_at, updated_at, deleted_at
      FROM employees
      WHERE id = ?
    `).get(id) as EmployeeRow | undefined;
    return row === undefined ? null : {
      id: row.id,
      personId: row.person_id,
      managerEmployeeId: row.manager_employee_id,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      deletedAt: row.deleted_at,
    };
  }

  public updateEmployeeProjection(
    id: string,
    projection: Partial<EmployeeProjection>,
  ): void {
    if (projection.personId !== undefined) {
      this.assertActivePerson(projection.personId);
    }
    if (projection.managerEmployeeId !== undefined &&
      projection.managerEmployeeId !== null) {
      this.assertActiveEmployee(projection.managerEmployeeId);
    }
    const updated = this.database.prepare(`
      UPDATE employees
      SET
        person_id = CASE WHEN ? = 1 THEN ? ELSE person_id END,
        manager_employee_id = CASE
          WHEN ? = 1 THEN ?
          ELSE manager_employee_id
        END,
        updated_at = CURRENT_TIMESTAMP
      WHERE id = ? AND deleted_at IS NULL
    `).run(
      'personId' in projection ? 1 : 0,
      projection.personId ?? null,
      'managerEmployeeId' in projection ? 1 : 0,
      projection.managerEmployeeId ?? null,
      id,
    );
    if (updated.changes === 0) {
      throw new Error(`Active Employee ${id} was not found`);
    }
  }

  public softDeletePerson(id: string): void {
    this.database.transaction(() => {
      const referenced = this.database.prepare(`
        SELECT 1
        WHERE EXISTS (
          SELECT 1 FROM employees
          WHERE person_id = ? AND deleted_at IS NULL
        ) OR EXISTS (
          SELECT 1 FROM mappings
          WHERE entity_id = 'entity-person'
            AND internal_id = ? AND state = 'MAPPED'
        )
        LIMIT 1
      `).get(id, id);
      if (referenced !== undefined) {
        throw identityConstraintViolation(
          `Person ${id} still has an active role or System Mapping`,
        );
      }
      const deleted = this.database.prepare(`
        UPDATE people
        SET deleted_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
        WHERE id = ? AND deleted_at IS NULL
      `).run(id);
      if (deleted.changes === 0) {
        throw new Error(`Active Person ${id} was not found`);
      }
    })();
  }

  public softDeleteEmployee(id: string): void {
    this.database.transaction(() => {
      const referenced = this.database.prepare(`
        SELECT 1
        WHERE EXISTS (
          SELECT 1 FROM employees
          WHERE manager_employee_id = ? AND deleted_at IS NULL
        ) OR EXISTS (
          SELECT 1 FROM mappings
          WHERE entity_id = 'entity-employee'
            AND internal_id = ? AND state = 'MAPPED'
        )
        LIMIT 1
      `).get(id, id);
      if (referenced !== undefined) {
        throw identityConstraintViolation(
          `Employee ${id} still has an active role or System Mapping`,
        );
      }
      const deleted = this.database.prepare(`
        UPDATE employees
        SET deleted_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
        WHERE id = ? AND deleted_at IS NULL
      `).run(id);
      if (deleted.changes === 0) {
        throw new Error(`Active Employee ${id} was not found`);
      }
    })();
  }

  public isDuplicate(
    sourceSystem: string,
    sourceId: string,
    ttlMs: number,
  ): boolean {
    this.database.prepare(`
      DELETE FROM dedup_cache
      WHERE julianday(seen_at) < julianday(?)
    `).run(new Date(Date.now() - ttlMs).toISOString());
    const cached = this.database.prepare(`
      SELECT seen_at
      FROM dedup_cache
      WHERE source_system = ? AND source_id = ?
    `).get(sourceSystem, sourceId);
    return cached !== undefined;
  }

  public cacheEvent(sourceSystem: string, sourceId: string): void {
    this.database.prepare(`
      INSERT OR REPLACE INTO dedup_cache (source_system, source_id, seen_at)
      VALUES (?, ?, CURRENT_TIMESTAMP)
    `).run(sourceSystem, sourceId);
  }

  public deleteExpiredRecords(retentionDays: number): number {
    return this.database.transaction(() => {
      const expiredTriggers = `
        SELECT id
        FROM triggers
        WHERE created_at < datetime('now', ? || ' days')
      `;
      const cutoff = `-${retentionDays}`;
      this.database.prepare(
        `DELETE FROM results WHERE transaction_id IN (${expiredTriggers})`,
      ).run(cutoff);
      this.database.prepare(`
        DELETE FROM action_delivery_attempts
        WHERE action_id IN (
          SELECT id
          FROM actions
          WHERE transaction_id IN (${expiredTriggers})
        )
      `).run(cutoff);
      this.database.prepare(
        `DELETE FROM actions WHERE transaction_id IN (${expiredTriggers})`,
      ).run(cutoff);
      return this.database.prepare(`
        DELETE FROM triggers
        WHERE created_at < datetime('now', ? || ' days')
      `).run(cutoff).changes;
    })();
  }

  public ensurePollingEntities(): void {
    this.database.prepare(`
      INSERT INTO systems (id, name, type, enabled)
      VALUES ('system-hr', 'HR', 'postgres', 1)
      ON CONFLICT(id) DO NOTHING
    `).run();
    this.database.prepare(`
      INSERT INTO entities (id, name, zod_schema)
      VALUES ('entity-employee', 'Employee', ?)
      ON CONFLICT(id) DO NOTHING
    `).run(JSON.stringify({
      identifierFields: ['email'],
      externalIdField: 'id',
    }));
  }

  public beginPollingRun(
    pollingRunId: string,
    systemId: string,
    entityId: string,
  ): void {
    this.database.prepare(`
      INSERT INTO polling_runs (
        id, system_id, entity_id, record_count, status
      ) VALUES (?, ?, ?, 0, 'RUNNING')
    `).run(pollingRunId, systemId, entityId);
  }

  public completePollingRun(
    pollingRunId: string,
    systemId: string,
    entityId: string,
    syncRunId: string,
    records: readonly PollingRecord[],
  ): void {
    this.database.transaction(() => {
      const insert = this.database.prepare(`
        INSERT INTO sync_logs (
          id, system_id, entity_id, external_id, identifier, payload, sync_run_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(system_id, entity_id, external_id, sync_run_id)
        DO NOTHING
      `);
      for (const record of records) {
        insert.run(
          record.id,
          systemId,
          entityId,
          record.externalId,
          record.identifier,
          JSON.stringify(record.payload),
          syncRunId,
        );
      }
      const externalIds = new Set(records.map((record) => record.externalId));
      const activeMappings = this.database.prepare(`
        SELECT id, external_id
        FROM mappings
        WHERE entity_id = ?
          AND system_id = ?
          AND state != 'ARCHIVED'
      `).all(entityId, systemId) as Array<{ id: string; external_id: string }>;
      const archiveMapping = this.database.prepare(`
        UPDATE mappings
        SET
          state = 'ARCHIVED',
          updated_at = CURRENT_TIMESTAMP,
          archived_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `);
      for (const mapping of activeMappings) {
        if (!externalIds.has(mapping.external_id)) {
          archiveMapping.run(mapping.id);
        }
      }
      this.database.prepare(`
        UPDATE polling_runs
        SET record_count = ?, status = 'SUCCESS',
            completed_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(records.length, pollingRunId);
    })();
  }

  public failPollingRun(pollingRunId: string, message: string): void {
    this.database.prepare(`
      UPDATE polling_runs
      SET status = 'FAILED',
          error_message = ?,
          completed_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(message, pollingRunId);
  }

  public beginReconciliationRun(
    runId: string,
    sourceSystemId: string,
    targetSystemId: string,
    entityId: string,
  ): void {
    this.database.prepare(`
      INSERT INTO reconciliation_runs (
        id, source_system_id, target_system_id, entity_id
      ) VALUES (?, ?, ?, ?)
    `).run(runId, sourceSystemId, targetSystemId, entityId);
  }

  public listLatestSyncLogs(
    systemId: string,
    entityId: string,
  ): PersistedSyncLog[] {
    return this.database.prepare(`
      WITH ranked AS (
        SELECT id, system_id, external_id, identifier, payload,
          ROW_NUMBER() OVER (
            PARTITION BY system_id, entity_id, external_id
            ORDER BY created_at DESC, rowid DESC
          ) AS rank
        FROM sync_logs
        WHERE system_id = ? AND entity_id = ?
      )
      SELECT id, system_id, external_id, identifier, payload
      FROM ranked
      WHERE rank = 1
    `).all(systemId, entityId) as PersistedSyncLog[];
  }

  public findReconciliationIdentity(
    entityId: string,
    log: PersistedSyncLog,
    state: ReconciliationState | 'ACTIVE',
  ): string | undefined {
    const stateFilter = state === 'ACTIVE'
      ? "state != 'ARCHIVED'"
      : 'state = ?';
    const order = state === 'ACTIVE'
      ? `ORDER BY CASE state
          WHEN 'MAPPED' THEN 0
          WHEN 'PENDING_MANUAL_REVIEW' THEN 1
          ELSE 2
        END, updated_at DESC`
      : 'ORDER BY updated_at DESC';
    const parameters: unknown[] = [entityId, log.system_id, log.external_id];
    if (state !== 'ACTIVE') parameters.push(state);
    const mapping = this.database.prepare(`
      SELECT internal_id
      FROM mappings
      WHERE entity_id = ?
        AND system_id = ?
        AND external_id = ?
        AND ${stateFilter}
      ${order}
      LIMIT 1
    `).get(...parameters) as { internal_id: string } | undefined;
    return mapping?.internal_id;
  }

  public upsertReconciliationMapping(
    entityId: string,
    mapping: ReconciliationMappingUpdate,
  ): void {
    const { log, internalId, state } = mapping;
    const existingMapped = this.database.prepare(`
      SELECT internal_id
      FROM mappings
      WHERE entity_id = ?
        AND system_id = ?
        AND external_id = ?
        AND state = 'MAPPED'
    `).get(entityId, log.system_id, log.external_id) as
      | { internal_id: string }
      | undefined;
    if (existingMapped) {
      if (state === 'MAPPED' && existingMapped.internal_id !== internalId) {
        throw new Error(
          `Mapped identity conflict for ${log.system_id}:${log.external_id}`,
        );
      }
      return;
    }
    const reusable = this.database.prepare(`
      SELECT id, state, identifier
      FROM mappings
      WHERE entity_id = ?
        AND system_id = ?
        AND external_id = ?
        AND internal_id = ?
        AND (
          (? = 'MAPPED' AND state IN ('PENDING_MANUAL_REVIEW', 'UNMAPPED'))
          OR (? = 'PENDING_MANUAL_REVIEW'
            AND state IN ('PENDING_MANUAL_REVIEW', 'UNMAPPED'))
          OR (? = 'UNMAPPED' AND state = 'UNMAPPED')
        )
      LIMIT 1
    `).get(
      entityId,
      log.system_id,
      log.external_id,
      internalId,
      state,
      state,
      state,
    ) as {
      id: string;
      state: ReconciliationState | 'ARCHIVED';
      identifier: string | null;
    } | undefined;
    if (reusable) {
      if (reusable.state === state && reusable.identifier === log.identifier) {
        return;
      }
      this.database.prepare(`
        UPDATE mappings
        SET state = ?, identifier = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(state, log.identifier, reusable.id);
      return;
    }
    this.database.prepare(`
      INSERT INTO mappings (
        id, entity_id, system_id, internal_id, external_id, identifier, state
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      randomUUID(),
      entityId,
      log.system_id,
      internalId,
      log.external_id,
      log.identifier,
      state,
    );
  }

  public archiveSupersededReconciliationMappings(
    entityId: string,
    logs: readonly PersistedSyncLog[],
    desiredMappings: ReadonlyMap<string, readonly ReconciliationMappingUpdate[]>,
    outcomes: ReadonlyMap<string, ReconciliationState>,
  ): void {
    const archive = this.database.prepare(`
      UPDATE mappings
      SET
        state = 'ARCHIVED',
        updated_at = CURRENT_TIMESTAMP,
        archived_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `);
    for (const log of logs) {
      const superseded = this.database.prepare(`
        SELECT id, internal_id
        FROM mappings
        WHERE entity_id = ?
          AND system_id = ?
          AND external_id = ?
          AND state IN ('PENDING_MANUAL_REVIEW', 'UNMAPPED')
      `).all(
        entityId,
        log.system_id,
        log.external_id,
      ) as Array<{ id: string; internal_id: string }>;
      const desiredActive = new Set(
        (desiredMappings.get(log.id) ?? [])
          .map((mapping) => mapping.internalId),
      );
      for (const mapping of superseded) {
        if (
          outcomes.get(log.id) === undefined ||
          !desiredActive.has(mapping.internal_id)
        ) {
          archive.run(mapping.id);
        }
      }
    }
  }

  public countExclusiveMappingViolations(entityId: string): number {
    const row = this.database.prepare(`
      SELECT COUNT(*) AS count
      FROM (
        SELECT internal_id
        FROM mappings
        WHERE entity_id = ? AND state = 'MAPPED'
        GROUP BY system_id, internal_id
        HAVING COUNT(*) > 1
      )
    `).get(entityId) as { count: number };
    return row.count;
  }

  public hasOtherMappedExternalRecord(
    entityId: string,
    log: PersistedSyncLog,
    internalId: string,
  ): boolean {
    return this.database.prepare(`
      SELECT 1
      FROM mappings
      WHERE entity_id = ?
        AND system_id = ?
        AND internal_id = ?
        AND external_id != ?
        AND state = 'MAPPED'
      LIMIT 1
    `).get(entityId, log.system_id, internalId, log.external_id) !== undefined;
  }

  public markSyncLogsState(
    logs: readonly PersistedSyncLog[],
    state: ReconciliationState,
  ): void {
    const update = this.database.prepare(`
      UPDATE sync_logs
      SET reconciliation_state = ?,
          reconciled_at = CASE
            WHEN ? = 'MAPPED' THEN COALESCE(reconciled_at, CURRENT_TIMESTAMP)
            ELSE NULL
          END
      WHERE id = ?
    `);
    for (const log of logs) update.run(state, state, log.id);
  }

  public completeReconciliationRun(
    runId: string,
    result: {
      matchedCount: number;
      unmappedCount: number;
      pendingManualReviewCount: number;
      status: 'SUCCESS' | 'PARTIAL';
      policySatisfied: boolean;
    },
  ): void {
    this.database.prepare(`
      UPDATE reconciliation_runs
      SET completed_at = CURRENT_TIMESTAMP,
          matched_count = ?,
          unmapped_count = ?,
          pending_manual_review_count = ?,
          status = ?,
          policy_satisfied = ?,
          status_message = ?
      WHERE id = ?
    `).run(
      result.matchedCount,
      result.unmappedCount,
      result.pendingManualReviewCount,
      result.status,
      result.policySatisfied ? 1 : 0,
      result.policySatisfied
        ? `Reconciliation completed: ${result.matchedCount} matched, ` +
          `${result.unmappedCount} unmapped, ` +
          `${result.pendingManualReviewCount} pending manual review; policy satisfied`
        : `Reconciliation completed: ${result.matchedCount} matched, ` +
          `${result.unmappedCount} unmapped, ` +
          `${result.pendingManualReviewCount} pending manual review; policy unsatisfied`,
      runId,
    );
  }

  public failReconciliationRun(runId: string, message: string): void {
    this.database.prepare(`
      UPDATE reconciliation_runs
      SET completed_at = CURRENT_TIMESTAMP,
          status = 'PARTIAL',
          policy_satisfied = 0,
          status_message = ?
      WHERE id = ?
    `).run(`Reconciliation failed: ${message}`, runId);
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

  private assertActivePerson(id: string): void {
    const person = this.database.prepare(`
      SELECT 1 FROM people WHERE id = ? AND deleted_at IS NULL
    `).get(id);
    if (person === undefined) {
      throw identityConstraintViolation(`Active Person ${id} was not found`);
    }
  }

  private assertActiveEmployee(id: string): void {
    const employee = this.database.prepare(`
      SELECT 1 FROM employees WHERE id = ? AND deleted_at IS NULL
    `).get(id);
    if (employee === undefined) {
      throw identityConstraintViolation(`Active Employee ${id} was not found`);
    }
  }
}

/**
 * Run all pending migrations.
 * This function is idempotent and safe to call multiple times.
 */
function runMigrations(
  db: Database.Database,
  contractRegistry: ContractRegistry,
  entityPersistence: EntityPersistenceContribution,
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

  runEntityPersistenceMigrations(db, entityPersistence, contractRegistry);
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
