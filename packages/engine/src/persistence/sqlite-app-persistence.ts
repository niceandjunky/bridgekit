// SPDX-License-Identifier: Apache-2.0
import Database from 'better-sqlite3';
import {
  randomUUID
} from 'crypto';
import path from 'path';
import {
  fileURLToPath
} from 'url';
import fs from 'fs';
import {
  compareSourceVersions,
  parseObservationMetadata,
  sourceVersionFromObservation,
  type DesireActionIdentity,
  type DesireObservation,
  type DesireObservationResult
} from '../contracts/desire-generation.js';
import type {
  DatabaseConnectionPort
} from '../domain/database-connection-port.js';
import type {
  BeginSyncBootstrapInput,
  SyncBootstrapReport,
  PollingEntityRegistration,
  PollingRecord,
  PollingSystemRegistration,
  PersistedSyncLog,
  ReconciliationDesiredProjection,
  ReconciliationMappingUpdate,
  PersistedSyncBootstrapRun,
  PersistedSyncBootstrapSnapshots,
  CompleteSyncProcessInput,
  RecordSyncProcessInput,
  SyncPersistenceContributionContext,
  SyncPersistenceModule
} from '../contracts/sync-persistence.js';
import {
  SyncBootstrapInspectionError
} from '../contracts/sync-persistence.js';
import type {
  ContractRegistry
} from '../contracts/host-contribution.js';
import {
  emptyAsyncEntityPersistenceContribution,
  EntityPersistenceRegistry,
  type AsyncEntityPersistenceContribution
} from '../contracts/entity-persistence.js';
import {
  createSqliteTarStorage,
  type SqliteTarStorage
} from './sqlite-tar-storage.js';
import {
  buildBootstrapEvidence,
  buildBootstrapProposal
} from './sqlite-bootstrap-storage.js';
import {
  createSqliteSyncStorageCapabilities,
  sqlitePollingEvidence,
  type SqliteSyncPersistenceStorage
} from './sqlite-sync-storage.js';
import type {
  AppPersistence,
  AppPersistenceOptions,
  AsyncAppPersistence,
  AsyncAppPersistenceSession,
  OpenedSyncPersistence,
  PersistenceStatement,
  SyncObservability,
  SyncPersistenceContributionsProvider,
  TarPersistence
} from './app-persistence-contract.js';
import {
  createEngineTarPersistenceEffects,
  registerSyncEngineTar
} from './engine-tar.js';
import {
  getSyncEngineIdentityState,
  registerSyncEngineIdentityState,
  selectEngineSupersededMappingIds
} from './engine-identity-state.js';
import type {
  EngineCanonicalIdentityCandidate,
  EngineDesiredProjectionState,
  EngineMappingState,
  EngineMappedTargetCandidate,
  EngineTargetMappingCandidate,
  LoadMappedTargetStateInput,
  PersistDeliveredProjectionInput,
  PersistDesiredProjectionInput,
  ResolveCanonicalIdentityInput,
  ResolveTargetMappingInput
} from './engine-identity-state.js';
import {
  planEngineSyncOccurrenceFinalization
} from './engine-sync-occurrence-transition.js';
import {
  createSyncEngineSyncLifecyclePersistenceEffects,
  registerSyncEngineSyncLifecycle
} from './engine-sync-lifecycle.js';
import {
  type EnginePollingEvidenceRecord
} from './engine-sync-polling-transition.js';
import {
  getSelectedSyncStorageCapabilities,
  registerSelectedSyncStorageCapabilities,
  type PersistSyncBootstrapRefreshOutcomeEffect,
  type PersistSyncBootstrapRefreshReviewCaseEffect
} from './sync-storage-capabilities.js';
import {
  planEngineSyncBootstrapReviewHandoff,
  resolveEngineSyncBootstrapReviewPhase
} from './engine-sync-bootstrap-review-transition.js';
import {
  engineSyncBootstrapRequired
} from './engine-sync-schedule-transition.js';
import {
  getSyncEngineRetention,
  registerSyncEngineRetention,
  type SyncEngineRetentionPersistenceEffects
} from './engine-retention.js';
import {
  normalizeTarRetentionCandidate,
  normalizeSyncRunRetentionCandidate,
  normalizeSyncSnapshotRetentionCandidate
} from './sync-retention-candidates.js';
import {
  initializeSqliteSchema
} from './sqlite-schema.js';
import type {
  SqliteDatabase,
  SqliteStatement
} from './sqlite-shared.js';
import {
  SqliteSyncPersistenceModule,
} from './sqlite-sync-persistence.js';
import {
  SessionAppPersistence,
  SqliteAsyncAppPersistenceSession,
  isDatabaseConnection,
  sqliteSyncMappingPersistenceEffects,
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

function deleteSqliteRetentionIds(
  ids: readonly string[],
  deleteBatch: (ids: readonly string[], placeholders: string) => number,
): number {
  let deleted = 0;
  for (let offset = 0; offset < ids.length; offset += 500) {
    const batch = ids.slice(offset, offset + 500);
    deleted += deleteBatch(
      batch,
      batch.map(() => '?').join(', '),
    );
  }
  return deleted;
}

class SqliteAppPersistence
implements AppPersistence, SqliteSyncPersistenceStorage {
  public readonly driver = 'sqlite';
  public readonly tar: TarPersistence;
  public readonly sync: SyncPersistenceModule;
  public readonly syncContext: SyncPersistenceContributionContext;
  public readonly tarStorage: SqliteTarStorage;

  public constructor(
    private readonly database: SqliteDatabase,
    entityPersistence: AsyncEntityPersistenceContribution =
      emptyAsyncEntityPersistenceContribution,
    syncContributions: SyncPersistenceContributionsProvider = {},
  ) {
    this.tarStorage = createSqliteTarStorage(database);
    this.tar = this.tarStorage.tar;
    registerSyncEngineTar(this, {
      transaction: (operation) => this.database.transaction(() =>
        operation(createEngineTarPersistenceEffects(this.tar, {
          isActionEligibleForDelivery: (actionId) =>
            this.sync.isActionEligibleForDelivery(actionId),
          updateDeliveryStatus: (transactionId) =>
            this.sync.updateDeliveryStatus(transactionId),
          completeTriggerProcessing: (input) =>
            this.sync.completeTriggerProcessing(input),
          claimWebhookDeduplication: (
            sourceSystem,
            sourceId,
            expiresBefore,
          ) => this.claimWebhookDeduplication(
            sourceSystem,
            sourceId,
            expiresBefore,
          ),
        })))(),
    });
    registerSyncEngineIdentityState(this, {
      effects: {
        loadCanonicalIdentityCandidates: (input) =>
          this.loadCanonicalIdentityCandidates(input),
        loadTargetMappingCandidates: (input) =>
          this.loadTargetMappingCandidates(input),
        loadMappedTargetCandidates: (input) =>
          this.loadMappedTargetCandidates(input),
        mappingPersistence: sqliteSyncMappingPersistenceEffects(
          this.database,
        ),
        persistDeliveredProjection: (input) =>
          this.persistDeliveredProjection(input),
        loadDesiredProjectionState: (input) =>
          this.loadDesiredProjectionState(
            input.entityId,
            input.internalId,
            input.targetSystemId,
          ),
        persistDesiredProjection: (input) =>
          this.persistDesiredProjection(input),
      },
    });
    this.sync = new SqliteSyncPersistenceModule(
      this,
      entityPersistence,
      syncContributions,
    );
    registerSelectedSyncStorageCapabilities(
      this,
      createSqliteSyncStorageCapabilities(this),
    );
    registerSyncEngineSyncLifecycle(this, {
      effects: createSyncEngineSyncLifecyclePersistenceEffects(this.sync),
    });
    registerSyncEngineRetention(this, {
      effects: () => this.engineRetentionPersistenceEffects(),
    });
    this.syncContext = {
      sync: this.sync,
      entities: new EntityPersistenceRegistry(entityPersistence).bind(
        new SqliteAsyncAppPersistenceSession(this),
      ),
    };
  }

  public get open(): boolean {
    return this.database.open;
  }

  public prepare(sql: string): PersistenceStatement {
    const statement: SqliteStatement = this.database.prepare(sql);
    return {
      run: (...parameters) => statement.run(...parameters),
      get: <Row>(...parameters: unknown[]) =>
        statement.get(...parameters) as Row | undefined,
      all: <Row>(...parameters: unknown[]) =>
        statement.all(...parameters) as Row[],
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
    return getSyncEngineIdentityState(this).resolveTargetMapping({
      entityId,
      internalId,
      targetSystemId: targetSystem,
    });
  }

  public getMappedTargetState(
    entityId: string,
    internalId: string,
    targetSystemId: string,
  ): {
    externalId: string;
    deliveredProjection: Record<string, unknown> | undefined;
  } | undefined {
    return getSyncEngineIdentityState(this).loadMappedTargetState({
      entityId,
      internalId,
      targetSystemId,
    });
  }

  public loadTargetMappingCandidates(
    input: ResolveTargetMappingInput,
  ): readonly EngineTargetMappingCandidate[] {
    return this.database.prepare(`
      SELECT
        source.internal_id AS source_internal_id,
        source.external_id AS source_external_id,
        source.state AS source_state,
        target.system_id AS target_system_id,
        target.external_id AS target_external_id,
        target.state AS target_state
      FROM mappings AS source
      LEFT JOIN mappings AS target
        ON target.entity_id = source.entity_id
       AND target.internal_id = source.internal_id
       AND target.system_id = ?
      WHERE source.entity_id = ?
    `).all(input.targetSystemId, input.entityId).map((row) => {
      const candidate = row as {
        source_internal_id: string;
        source_external_id: string;
        source_state: EngineMappingState;
        target_system_id: string | null;
        target_external_id: string | null;
        target_state: EngineMappingState | null;
      };
      return {
        sourceInternalId: candidate.source_internal_id,
        sourceExternalId: candidate.source_external_id,
        sourceState: candidate.source_state,
        targetSystemId: candidate.target_system_id ?? undefined,
        targetExternalId: candidate.target_external_id ?? undefined,
        targetState: candidate.target_state ?? undefined,
      };
    });
  }

  public loadMappedTargetCandidates(
    input: LoadMappedTargetStateInput,
  ): readonly EngineMappedTargetCandidate[] {
    return this.database.prepare(`
      SELECT mappings.external_id, mappings.state,
             desired_projections.delivered_projection
      FROM mappings
      LEFT JOIN desired_projections
        ON desired_projections.entity_id = mappings.entity_id
       AND desired_projections.internal_id = mappings.internal_id
       AND desired_projections.target_system_id = mappings.system_id
      WHERE mappings.entity_id = ?
        AND mappings.internal_id = ?
        AND mappings.system_id = ?
    `).all(
      input.entityId,
      input.internalId,
      input.targetSystemId,
    ).map((row) => {
      const candidate = row as {
        external_id: string;
        state: EngineMappingState;
        delivered_projection: string | null;
      };
      return {
        externalId: candidate.external_id,
        mappingState: candidate.state,
        deliveredProjection: candidate.delivered_projection === null
          ? undefined
          : JSON.parse(candidate.delivered_projection) as Record<
              string,
              unknown
            >,
      };
    });
  }

  public loadDesiredProjectionState(
    entityId: string,
    internalId: string,
    targetSystemId: string,
  ): EngineDesiredProjectionState | undefined {
    const state = this.database.prepare(`
        SELECT delivered_projection, delivered_at
        FROM desired_projections
        WHERE entity_id = ?
          AND internal_id = ?
          AND target_system_id = ?
        LIMIT 1
    `).get(entityId, internalId, targetSystemId) as {
        delivered_projection: string | null;
        delivered_at: string | null;
    } | undefined;
    if (state === undefined) return undefined;
    return {
        deliveredProjection: state.delivered_projection === null
          ? undefined
          : JSON.parse(state.delivered_projection) as Record<string, unknown>,
        deliveredAt: state.delivered_at ?? undefined,
    };
  }

  public persistDesiredProjection(input: PersistDesiredProjectionInput): void {
    this.database.prepare(`
        INSERT INTO desired_projections (
          entity_id, internal_id, source_system_id, source_external_id,
          target_system_id, projection, source_present, polling_run_id,
          delivered_projection, delivered_at, source_version_kind,
          source_version, desire_generation
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(
          entity_id, source_system_id, target_system_id, internal_id
        ) DO UPDATE SET
          source_external_id = excluded.source_external_id,
          projection = excluded.projection,
          source_present = excluded.source_present,
          polling_run_id = excluded.polling_run_id,
          delivered_projection = excluded.delivered_projection,
          delivered_at = excluded.delivered_at,
          source_version_kind = excluded.source_version_kind,
          source_version = excluded.source_version,
          desire_generation = excluded.desire_generation,
          updated_at = CURRENT_TIMESTAMP
    `).run(
        input.entityId,
        input.internalId,
        input.sourceSystemId,
        input.sourceExternalId,
        input.targetSystemId,
        JSON.stringify(input.projection),
        input.sourcePresent ? 1 : 0,
        input.pollingRunId,
        input.deliveredProjection === undefined
          ? null
          : JSON.stringify(input.deliveredProjection),
        input.deliveredAt ?? null,
        input.sourceVersionKind ?? null,
        input.sourceVersion ?? null,
        input.desireGeneration,
    );
  }

  public persistDeliveredProjection(
    input: PersistDeliveredProjectionInput,
  ): void {
    const updated = this.database.prepare(`
      UPDATE desired_projections
      SET delivered_projection = ?,
          delivered_at = ?,
          updated_at = CURRENT_TIMESTAMP
      WHERE entity_id = ?
        AND internal_id = ?
        AND target_system_id = ?
    `).run(
      JSON.stringify(input.projection),
      input.deliveredAt,
      input.entityId,
      input.internalId,
      input.targetSystemId,
    );
    if (updated.changes === 0) {
      throw new Error(
        `No desired projection exists for ${input.entityId}:` +
          `${input.internalId} and ${input.targetSystemId}`,
      );
    }
  }

  public resolveCanonicalIdentity(
    entityId: string,
    systemId: string,
    externalId: string,
  ): string | undefined {
    return getSyncEngineIdentityState(this).resolveCanonicalIdentity({
      entityId,
      systemId,
      externalId,
    });
  }

  public loadCanonicalIdentityCandidates(
    input: ResolveCanonicalIdentityInput,
  ): readonly EngineCanonicalIdentityCandidate[] {
    return this.database.prepare(`
      SELECT internal_id, system_id, external_id, state
      FROM mappings
      WHERE entity_id = ?
        AND external_id = ?
    `).all(input.entityId, input.externalId).map((row) => {
      const candidate = row as {
        internal_id: string;
        system_id: string;
        external_id: string;
        state: EngineMappingState;
      };
      return {
        internalId: candidate.internal_id,
        systemId: candidate.system_id,
        externalId: candidate.external_id,
        state: candidate.state,
      };
    });
  }

  public replaceMapping(
    entityId: string,
    internalId: string,
    targetSystem: string,
    externalId: string,
  ): void {
    getSyncEngineIdentityState(this).replaceMapping({
      entityId,
      internalId,
      systemId: targetSystem,
      externalId,
    });
  }

  public archiveMapping(
    entityId: string,
    internalId: string,
    targetSystem: string,
  ): void {
    getSyncEngineIdentityState(this).archiveMapping({
      entityId,
      internalId,
      systemId: targetSystem,
    });
  }

  public archiveMappingByExternalId(
    entityId: string,
    targetSystem: string,
    externalId: string,
  ): void {
    getSyncEngineIdentityState(this).archiveMappingByExternalId({
      entityId,
      systemId: targetSystem,
      externalId,
    });
  }

  public claimWebhookDeduplication(
    sourceSystem: string,
    sourceId: string,
    expiresBefore: string,
  ): boolean {
    return this.tarStorage.claimWebhookDeduplication(
      sourceSystem,
      sourceId,
      expiresBefore,
    );
  }

  public deleteExpiredRecords(retentionDays: number): number {
    return getSyncEngineRetention(this).cleanupTar({
      tarRetentionDays: retentionDays,
      syncRetentionDays: retentionDays,
    });
  }

  public engineRetentionPersistenceEffects(
  ): SyncEngineRetentionPersistenceEffects {
    const database = this.database;
    return {
      mode: 'sync',
      tar: {
        transaction: (operation) => database.transaction(() =>
          operation({
            loadCandidates: (selection) => {
              const candidates = database.prepare(`
                SELECT
                  candidate.id,
                  julianday(candidate.created_at) < julianday(?) AS expired,
                  EXISTS (
                    SELECT 1
                    FROM actions
                    WHERE actions.transaction_id = candidate.id
                      AND actions.status IN ('PENDING', 'PROCESSING')
                  ) AS hasPendingDelivery,
                  EXISTS (
                    SELECT 1
                    FROM sync_runs
                    WHERE sync_runs.trigger_id = candidate.id
                      AND (
                        sync_runs.completed_at IS NULL
                        OR EXISTS (
                          SELECT 1
                          FROM sync_schedules
                          WHERE sync_schedules.active_run_id = sync_runs.id
                        )
                        OR EXISTS (
                          SELECT 1
                          FROM polling_runs
                          WHERE polling_runs.sync_run_id = sync_runs.id
                        )
                      )
                  ) AS isCurrent,
                  (
                    EXISTS (
                      SELECT 1
                      FROM actions
                      WHERE actions.transaction_id = candidate.id
                        AND actions.status IN ('PENDING', 'PROCESSING')
                    )
                    OR EXISTS (
                      SELECT 1
                      FROM sync_runs
                      INNER JOIN sync_bootstrap_runs
                        ON sync_bootstrap_runs.sync_run_id = sync_runs.id
                      WHERE sync_runs.trigger_id = candidate.id
                        AND sync_bootstrap_runs.status = 'FAILED'
                    )
                  ) AS isFailedRecoverable,
                  EXISTS (
                    SELECT 1
                    FROM sync_runs
                    INNER JOIN sync_bootstrap_runs
                      ON sync_bootstrap_runs.sync_run_id = sync_runs.id
                    WHERE sync_runs.trigger_id = candidate.id
                      AND sync_bootstrap_runs.status = 'AWAITING_REVIEW'
                  ) AS isActiveReview,
                  EXISTS (
                    SELECT 1
                    FROM sync_runs
                    INNER JOIN sync_bootstrap_runs
                      ON sync_bootstrap_runs.sync_run_id = sync_runs.id
                    WHERE sync_runs.trigger_id = candidate.id
                      AND sync_bootstrap_runs.status NOT IN (
                        'FAILED',
                        'AWAITING_REVIEW',
                        'SUCCESS'
                      )
                  ) AS isActivating,
                  EXISTS (
                    SELECT 1
                    FROM sync_runs
                    INNER JOIN sync_bootstrap_runs
                      ON sync_bootstrap_runs.sync_run_id = sync_runs.id
                    WHERE sync_runs.trigger_id = candidate.id
                      AND sync_bootstrap_runs.status = 'SUCCESS'
                  ) AS isSuccessful
                FROM triggers AS candidate
                WHERE julianday(candidate.created_at) < julianday(?)
              `).all(
                selection.cutoffAt,
                selection.cutoffAt,
              ) as Array<{
                id: string;
                expired: number;
                hasPendingDelivery: number;
                isCurrent: number;
                isFailedRecoverable: number;
                isActiveReview: number;
                isActivating: number;
                isSuccessful: number;
              }>;
              return candidates.map(normalizeTarRetentionCandidate);
            },
            deleteResults: (triggerIds) =>
              deleteSqliteRetentionIds(
                triggerIds,
                (batch, placeholders) => database.prepare(`
                  DELETE FROM results
                  WHERE transaction_id IN (${placeholders})
                `).run(...batch).changes,
              ),
            deleteDeliveryAttempts: (triggerIds) =>
              deleteSqliteRetentionIds(
                triggerIds,
                (batch, placeholders) => database.prepare(`
                  DELETE FROM action_delivery_attempts
                  WHERE action_id IN (
                    SELECT id
                    FROM actions
                    WHERE transaction_id IN (${placeholders})
                  )
                `).run(...batch).changes,
              ),
            deleteActions: (triggerIds) =>
              deleteSqliteRetentionIds(
                triggerIds,
                (batch, placeholders) => database.prepare(`
                  DELETE FROM actions
                  WHERE transaction_id IN (${placeholders})
                `).run(...batch).changes,
              ),
            deleteCompletedSyncRuns: (triggerIds) =>
              deleteSqliteRetentionIds(
                triggerIds,
                (batch, placeholders) => database.prepare(`
                  DELETE FROM sync_runs
                  WHERE trigger_id IN (${placeholders})
                    AND completed_at IS NOT NULL
                `).run(...batch).changes,
              ),
            deleteTriggers: (triggerIds) =>
              deleteSqliteRetentionIds(
                triggerIds,
                (batch, placeholders) => database.prepare(`
                  DELETE FROM triggers
                  WHERE id IN (${placeholders})
                `).run(...batch).changes,
              ),
          }))(),
      },
      sync: {
        transaction: (operation) => database.transaction(() =>
          operation({
            loadSnapshotCandidates: (selection) => {
              const hasDesiredProjections = database.prepare(`
                SELECT 1
                FROM sqlite_master
                WHERE type = 'table' AND name = 'desired_projections'
              `).get() !== undefined;
              const candidates = database.prepare(`
                SELECT
                  candidate.id,
                  julianday(candidate.completed_at) <
                    julianday(?) AS expired,
                  candidate.status = 'RUNNING' AS isRunning,
                  EXISTS (
                    SELECT 1
                    FROM polling_runs AS latest
                    WHERE latest.system_id = candidate.system_id
                      AND (
                        latest.entity_id = candidate.entity_id
                        OR (
                          latest.entity_id IS NULL
                          AND candidate.entity_id IS NULL
                        )
                      )
                      AND latest.status = 'SUCCESS'
                      AND (
                        latest.completed_at > candidate.completed_at
                        OR (
                          latest.completed_at = candidate.completed_at
                          AND latest.id > candidate.id
                        )
                      )
                  ) AS hasNewerSuccessfulSnapshot,
                  EXISTS (
                    SELECT 1
                    FROM sync_runs
                    INNER JOIN actions
                      ON actions.transaction_id = sync_runs.trigger_id
                    WHERE sync_runs.id = candidate.sync_run_id
                      AND actions.status IN ('PENDING', 'PROCESSING')
                  ) AS hasPendingDelivery,
                  EXISTS (
                    SELECT 1
                    FROM sync_runs
                    WHERE sync_runs.id = candidate.sync_run_id
                      AND sync_runs.completed_at IS NULL
                  ) AS hasActiveRun,
                  EXISTS (
                    SELECT 1
                    FROM sync_logs
                    WHERE sync_logs.polling_run_id = candidate.id
                      AND sync_logs.reconciliation_state =
                        'PENDING_MANUAL_REVIEW'
                  ) AS hasOpenReview,
                  EXISTS (
                    SELECT 1
                    FROM sync_bootstrap_runs
                    WHERE (
                      sync_bootstrap_runs.source_polling_run_id =
                        candidate.id
                      OR sync_bootstrap_runs.target_polling_run_id =
                        candidate.id
                    )
                  ) AS hasBootstrapEvidence,
                  EXISTS (
                    SELECT 1
                    FROM sync_bootstrap_runs
                    WHERE (
                      sync_bootstrap_runs.source_polling_run_id =
                        candidate.id
                      OR sync_bootstrap_runs.target_polling_run_id =
                        candidate.id
                    )
                      AND sync_bootstrap_runs.status = 'FAILED'
                  ) AS hasFailedBootstrap,
                  EXISTS (
                    SELECT 1
                    FROM sync_bootstrap_runs
                    WHERE (
                      sync_bootstrap_runs.source_polling_run_id =
                        candidate.id
                      OR sync_bootstrap_runs.target_polling_run_id =
                        candidate.id
                    )
                      AND sync_bootstrap_runs.status = 'AWAITING_REVIEW'
                  ) AS hasActiveBootstrapReview,
                  EXISTS (
                    SELECT 1
                    FROM sync_bootstrap_runs
                    WHERE (
                      sync_bootstrap_runs.source_polling_run_id =
                        candidate.id
                      OR sync_bootstrap_runs.target_polling_run_id =
                        candidate.id
                    )
                      AND sync_bootstrap_runs.status = 'SUCCESS'
                  ) AS hasSuccessfulBootstrap,
                  EXISTS (
                    SELECT 1
                    FROM sync_bootstrap_runs
                    INNER JOIN sync_bootstrap_review_cases
                      ON sync_bootstrap_review_cases.bootstrap_run_id =
                        sync_bootstrap_runs.id
                    WHERE (
                        sync_bootstrap_runs.source_polling_run_id =
                          candidate.id
                        OR sync_bootstrap_runs.target_polling_run_id =
                          candidate.id
                      )
                      AND sync_bootstrap_review_cases.state = 'OPEN'
                      AND sync_bootstrap_review_cases.snapshot_status =
                        'CURRENT'
                  ) AS hasOpenBootstrapReview,
                  EXISTS (
                    SELECT 1
                    FROM sync_schedules
                    INNER JOIN sync_runs
                      ON sync_runs.id = sync_schedules.active_run_id
                    WHERE sync_runs.id = candidate.sync_run_id
                  ) AS hasActiveSchedule
                  ${hasDesiredProjections ? `, EXISTS (
                    SELECT 1
                    FROM desired_projections
                    WHERE desired_projections.polling_run_id =
                      candidate.id
                  ) AS hasDesiredProjectionReference` : `,
                  0 AS hasDesiredProjectionReference`}
                FROM polling_runs AS candidate
                WHERE candidate.completed_at IS NOT NULL
                  AND julianday(candidate.completed_at) < julianday(?)
              `).all(
                selection.cutoffAt,
                selection.cutoffAt,
              ) as Array<{
                id: string;
                expired: number;
                hasNewerSuccessfulSnapshot: number;
                hasPendingDelivery: number;
                hasActiveRun: number;
                hasOpenReview: number;
                hasBootstrapEvidence: number;
                hasFailedBootstrap: number;
                hasActiveBootstrapReview: number;
                hasSuccessfulBootstrap: number;
                hasOpenBootstrapReview: number;
                hasActiveSchedule: number;
                hasDesiredProjectionReference: number;
              }>;
              return candidates.map(
                normalizeSyncSnapshotRetentionCandidate,
              );
            },
            deleteSnapshotLogs: (pollingRunIds) =>
              deleteSqliteRetentionIds(
                pollingRunIds,
                (batch, placeholders) => database.prepare(`
                  DELETE FROM sync_logs
                  WHERE polling_run_id IN (${placeholders})
                `).run(...batch).changes,
              ),
            deleteSnapshots: (pollingRunIds) =>
              deleteSqliteRetentionIds(
                pollingRunIds,
                (batch, placeholders) => database.prepare(`
                  DELETE FROM polling_runs
                  WHERE id IN (${placeholders})
                `).run(...batch).changes,
              ),
            loadRunCandidates: (selection) => {
              const candidates = database.prepare(`
                SELECT
                  candidate.id,
                  julianday(candidate.completed_at) <
                    julianday(?) AS expired,
                  EXISTS (
                    SELECT 1
                    FROM sync_schedules
                    WHERE sync_schedules.active_run_id = candidate.id
                  ) AS hasActiveSchedule,
                  EXISTS (
                    SELECT 1
                    FROM polling_runs
                    WHERE polling_runs.sync_run_id = candidate.id
                  ) AS hasSnapshot,
                  EXISTS (
                    SELECT 1
                    FROM actions
                    WHERE actions.transaction_id = candidate.trigger_id
                      AND actions.status IN ('PENDING', 'PROCESSING')
                  ) AS hasPendingDelivery,
                  EXISTS (
                    SELECT 1
                    FROM sync_bootstrap_runs
                    WHERE sync_bootstrap_runs.sync_run_id = candidate.id
                  ) AS hasBootstrapEvidence,
                  EXISTS (
                    SELECT 1
                    FROM sync_bootstrap_runs
                    WHERE sync_bootstrap_runs.sync_run_id = candidate.id
                      AND sync_bootstrap_runs.status = 'FAILED'
                  ) AS hasFailedBootstrap,
                  EXISTS (
                    SELECT 1
                    FROM sync_bootstrap_runs
                    WHERE sync_bootstrap_runs.sync_run_id = candidate.id
                      AND sync_bootstrap_runs.status = 'AWAITING_REVIEW'
                  ) AS hasActiveBootstrapReview,
                  EXISTS (
                    SELECT 1
                    FROM sync_bootstrap_runs
                    WHERE sync_bootstrap_runs.sync_run_id = candidate.id
                      AND sync_bootstrap_runs.status = 'SUCCESS'
                  ) AS hasSuccessfulBootstrap
                FROM sync_runs AS candidate
                WHERE candidate.completed_at IS NOT NULL
                  AND julianday(candidate.completed_at) < julianday(?)
              `).all(
                selection.cutoffAt,
                selection.cutoffAt,
              ) as Array<{
                id: string;
                expired: number;
                hasActiveSchedule: number;
                hasSnapshot: number;
                hasPendingDelivery: number;
                hasBootstrapEvidence: number;
                hasFailedBootstrap: number;
                hasActiveBootstrapReview: number;
                hasSuccessfulBootstrap: number;
              }>;
              return candidates.map(
                normalizeSyncRunRetentionCandidate,
              );
            },
            deleteRuns: (syncRunIds) =>
              deleteSqliteRetentionIds(
                syncRunIds,
                (batch, placeholders) => database.prepare(`
                  DELETE FROM sync_runs
                  WHERE id IN (${placeholders})
                `).run(...batch).changes,
              ),
          }))(),
      },
    };
  }

  public deleteExpiredSyncRecords(retentionDays: number): number {
    return getSyncEngineRetention(this).cleanupSync({
      tarRetentionDays: retentionDays,
      syncRetentionDays: retentionDays,
    });
  }

  public getSyncObservability(): SyncObservability {
    const scheduleRows = this.database.prepare(`
      SELECT process_name, enabled, next_due_at, active_run_id,
             lease_owner, lease_expires_at
      FROM sync_schedules
      ORDER BY process_name
    `).all() as Array<{
      process_name: string;
      enabled: number;
      next_due_at: string;
      active_run_id: string | null;
      lease_owner: string | null;
      lease_expires_at: string | null;
    }>;
    const activeRunRows = this.database.prepare(`
      SELECT id, process_name, phase, attempts, lease_owner,
             lease_expires_at, updated_at
      FROM sync_runs
      WHERE completed_at IS NULL
      ORDER BY created_at
    `).all() as Array<{
      id: string;
      process_name: string;
      phase: string;
      attempts: number;
      lease_owner: string | null;
      lease_expires_at: string | null;
      updated_at: string;
    }>;
    const snapshot = this.database.prepare(`
      SELECT
        SUM(CASE WHEN status = 'SUCCESS' THEN 1 ELSE 0 END) AS success,
        SUM(CASE WHEN status <> 'SUCCESS' THEN 1 ELSE 0 END) AS incomplete,
        COALESCE(SUM(record_count), 0) AS records
      FROM polling_runs
    `).get() as {
      success: number | null;
      incomplete: number | null;
      records: number | null;
    };
    const actionRows = this.database.prepare(`
      SELECT status, COUNT(*) AS count
      FROM actions
      GROUP BY status
    `).all() as Array<{ status: string; count: number }>;
    const result = this.database.prepare(`
      SELECT
        SUM(CASE WHEN status = 'RETRY_PENDING' THEN 1 ELSE 0 END)
          AS retry_pending
      FROM results
    `).get() as { retry_pending: number | null };
    const ambiguous = this.database.prepare(`
      SELECT COUNT(*) AS count
      FROM action_delivery_attempts AS latest
      WHERE latest.ambiguous = 1
        AND latest.attempt_number = (
          SELECT MAX(attempt.attempt_number)
          FROM action_delivery_attempts AS attempt
          WHERE attempt.action_id = latest.action_id
        )
    `).get() as { count: number };
    const actionCounts = Object.fromEntries(
      actionRows.map(({ status, count }) => [status, count]),
    );
    const oldestReview = this.database.prepare(`
      SELECT id, sync_run_id, source, reason, created_at
      FROM (
        SELECT id, sync_run_id, 'NORMAL_SYNC' AS source,
               reconciliation_state AS reason, created_at
        FROM sync_logs
        WHERE reconciliation_state = 'PENDING_MANUAL_REVIEW'
        UNION ALL
        SELECT review.id, bootstrap.sync_run_id, 'BOOTSTRAP' AS source,
               'OPEN_BOOTSTRAP_REVIEW' AS reason, review.created_at
        FROM sync_bootstrap_review_cases AS review
        INNER JOIN sync_bootstrap_runs AS bootstrap
          ON bootstrap.id = review.bootstrap_run_id
        WHERE review.state = 'OPEN'
      )
      ORDER BY created_at
      LIMIT 1
    `).get() as {
      id: string;
      sync_run_id: string;
      source: 'NORMAL_SYNC' | 'BOOTSTRAP';
      reason: string;
      created_at: string;
    } | undefined;

    return {
      schedules: scheduleRows.map((row) => ({
        processName: row.process_name,
        enabled: row.enabled === 1,
        nextDueAt: row.next_due_at,
        activeRunId: row.active_run_id,
        leaseOwner: row.lease_owner,
        leaseExpiresAt: row.lease_expires_at,
      })),
      activeRuns: activeRunRows.map((row) => ({
        id: row.id,
        processName: row.process_name,
        phase: row.phase,
        attempts: row.attempts,
        leaseOwner: row.lease_owner,
        leaseExpiresAt: row.lease_expires_at,
        updatedAt: row.updated_at,
      })),
      snapshots: {
        success: snapshot.success ?? 0,
        incomplete: snapshot.incomplete ?? 0,
        records: snapshot.records ?? 0,
      },
      actions: {
        pending: actionCounts.PENDING ?? 0,
        processing: actionCounts.PROCESSING ?? 0,
        success: actionCounts.SUCCESS ?? 0,
        failed: actionCounts.FAILED ?? 0,
        retryPending: result.retry_pending ?? 0,
        ambiguous: ambiguous.count,
        superseded: actionCounts.SUPERSEDED ?? 0,
      },
      oldestReviewCase: oldestReview === undefined
        ? null
        : {
            id: oldestReview.id,
            syncRunId: oldestReview.sync_run_id,
            source: oldestReview.source,
            reason: oldestReview.reason,
            createdAt: oldestReview.created_at,
          },
    };
  }

  public ensurePollingEntities(
    system: PollingSystemRegistration,
    entity: PollingEntityRegistration,
  ): void {
    this.database.prepare(`
      INSERT INTO systems (id, name, type, enabled)
      VALUES (?, ?, ?, 1)
      ON CONFLICT(id) DO NOTHING
    `).run(system.id, system.name, system.connectionType);
    this.database.prepare(`
      INSERT INTO entities (id, name, zod_schema)
      VALUES (?, ?, ?)
      ON CONFLICT(id) DO NOTHING
    `).run(entity.id, entity.name, JSON.stringify(entity.schema));
  }

  private requirePollingRun(
    pollingRunId: string,
    systemId: string,
    entityId: string,
    expectedStatus: PollingRunStatus,
    operation: string,
  ): void {
    const pollingRun = this.database.prepare(`
      SELECT system_id, entity_id, status
      FROM polling_runs
      WHERE id = ?
    `).get(pollingRunId) as Pick<
      PollingRunRecord,
      'system_id' | 'entity_id' | 'status'
    > | undefined;
    if (
      pollingRun === undefined ||
      pollingRun.system_id !== systemId ||
      pollingRun.entity_id !== entityId ||
      pollingRun.status !== expectedStatus
    ) {
      throw new Error(`Poll Run ${pollingRunId} cannot ${operation}`);
    }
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
      ON CONFLICT(id) DO NOTHING
    `).run(pollingRunId, systemId, entityId);
    this.requirePollingRun(
      pollingRunId,
      systemId,
      entityId,
      'RUNNING',
      'be resumed',
    );
  }

  public completePollingRun(
    pollingRunId: string,
    systemId: string,
    entityId: string,
    syncRunId: string,
    records: readonly PollingRecord[],
    options?: { preserveMappings?: boolean },
  ): {
    readonly pollingRunId: string;
    readonly evidence: readonly EnginePollingEvidenceRecord[];
  } {
    const externalIds = records.map(({ externalId }) => externalId);
    this.requirePollingRun(
      pollingRunId,
      systemId,
      entityId,
      'RUNNING',
      'publish its snapshot',
    );

    return this.database.transaction(() => {
      this.database.prepare(`
        DELETE FROM sync_logs
        WHERE polling_run_id = ?
      `).run(pollingRunId);
      const completedSnapshot = this.database.prepare(`
        SELECT id
        FROM polling_runs
        WHERE system_id = ?
          AND entity_id = ?
          AND sync_run_id = ?
          AND status = 'SUCCESS'
        LIMIT 1
      `).get(systemId, entityId, syncRunId) as
        | { id: string }
        | undefined;
      if (completedSnapshot !== undefined) {
        this.database.prepare(`
          DELETE FROM polling_pages
          WHERE polling_run_id = ?
        `).run(pollingRunId);
        this.database.prepare(`
          DELETE FROM polling_runs
          WHERE id = ?
        `).run(pollingRunId);
        return {
          pollingRunId: completedSnapshot.id,
          evidence: sqlitePollingEvidence(this, completedSnapshot.id),
        };
      }
      const insert = this.database.prepare(`
        INSERT INTO sync_logs (
          id, system_id, entity_id, external_id, identifier, payload,
          identity_projection, transfer_projection, source_representation,
          observation_metadata, sync_run_id, polling_run_id,
          source_version_kind, source_version
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(system_id, entity_id, external_id, sync_run_id)
        DO NOTHING
      `);
      for (const record of records) {
        const sourceVersion = sourceVersionFromObservation(
          record.observationMetadata,
        );
        insert.run(
          record.id,
          systemId,
          entityId,
          record.externalId,
          record.identifier,
          JSON.stringify(record.sourceRepresentation),
          JSON.stringify(record.identityProjection),
          JSON.stringify(record.transferProjection),
          JSON.stringify(record.sourceRepresentation),
          JSON.stringify(record.observationMetadata),
          syncRunId,
          pollingRunId,
          sourceVersion?.kind ?? null,
          sourceVersion?.value ?? null,
        );
      }
      const persistedEvidence = sqlitePollingEvidence(this, pollingRunId);
      const publishedExternalIds = new Set(externalIds);
      const mappingExternalIdAliases = new Set(
        records.flatMap((record) => record.mappingExternalIdAliases),
      );
      const activeMappings = this.database.prepare(`
        SELECT id, external_id
        FROM mappings
        WHERE entity_id = ?
          AND system_id = ?
          AND state != 'ARCHIVED'
      `).all(entityId, systemId) as Array<{ id: string; external_id: string }>;
      if (options?.preserveMappings !== true) {
        const hasArchivedAt = this.database.prepare(`
          SELECT 1
          FROM pragma_table_info('mappings')
          WHERE name = 'archived_at'
        `).get() !== undefined;
        const archiveMapping = hasArchivedAt
          ? this.database.prepare(`
              UPDATE mappings
              SET
                state = 'ARCHIVED',
                updated_at = CURRENT_TIMESTAMP,
                archived_at = CURRENT_TIMESTAMP
              WHERE id = ?
            `)
          : this.database.prepare(`
              UPDATE mappings
              SET
                state = 'ARCHIVED',
                updated_at = CURRENT_TIMESTAMP
              WHERE id = ?
            `);
        for (const mapping of activeMappings) {
          if (
            !publishedExternalIds.has(mapping.external_id) &&
            !mappingExternalIdAliases.has(mapping.external_id)
          ) {
            archiveMapping.run(mapping.id);
          }
        }
      }
      this.database.prepare(`
        UPDATE polling_runs
        SET record_count = ?, status = 'SUCCESS',
              sync_run_id = ?, completed_at = CURRENT_TIMESTAMP,
              next_attempt_at = NULL, diagnostics = NULL, error_message = NULL
        WHERE id = ?
      `).run(records.length, syncRunId, pollingRunId);
      return { pollingRunId, evidence: persistedEvidence };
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

  public beginSyncBootstrap(input: BeginSyncBootstrapInput): void {
    this.database.transaction(() => {
      const storage = getSelectedSyncStorageCapabilities(this);
      const loaded = storage.schedule.load({
        processName: input.processName,
      });
      if (loaded instanceof Promise) {
        throw new Error('Synchronous schedule storage returned a Promise');
      }
      const scheduleWasEnabled = loaded.kind === 'FOUND'
        ? loaded.value.bootstrapWasEnabled ?? loaded.value.enabled
        : null;
      const begun = storage.bootstrap.beginPolling({
        ...input,
        scheduleWasEnabled,
      });
      if (begun instanceof Promise) {
        throw new Error('Synchronous Bootstrap storage returned a Promise');
      }
      const gated = storage.schedule.applyBootstrapGate({
        processName: input.processName,
        required: true,
      });
      if (gated instanceof Promise) {
        throw new Error('Synchronous schedule storage returned a Promise');
      }
    })();
  }

  public awaitSyncBootstrap(input: BeginSyncBootstrapInput): void {
    this.database.transaction(() => {
      const loaded = getSelectedSyncStorageCapabilities(this)
        .schedule.load({ processName: input.processName });
      if (loaded instanceof Promise) {
        throw new Error('Synchronous schedule storage returned a Promise');
      }
      const admitted = getSelectedSyncStorageCapabilities(this)
        .bootstrap.admitForStart({
          ...input,
          scheduleWasEnabled: loaded.kind === 'FOUND'
            ? loaded.value.bootstrapWasEnabled ?? loaded.value.enabled
            : null,
        });
      if (admitted instanceof Promise) {
        throw new Error('Synchronous Bootstrap storage returned a Promise');
      }
    })();
  }

  public completeSyncBootstrap(report: SyncBootstrapReport): void {
    this.database.transaction(() => {
      const storage = getSelectedSyncStorageCapabilities(this).bootstrap;
      const evidenceStorage = storage.loadRefreshEvidence({
        bootstrapRunId: report.bootstrapRunId,
        sourcePollingRunId: report.sourcePollingRunId,
        targetPollingRunId: report.targetPollingRunId,
      });
      if (evidenceStorage instanceof Promise) {
        throw new Error('Synchronous Bootstrap storage returned a Promise');
      }
      const snapshotLogs = evidenceStorage.logs;
      const logsByRecord = new Map(
        snapshotLogs.map((log) => [
          `${log.systemId}:${log.externalId}`,
          log,
        ]),
      );
      const outcomes: PersistSyncBootstrapRefreshOutcomeEffect[] = [];
      const reviewCases: PersistSyncBootstrapRefreshReviewCaseEffect[] = [];
      for (const record of report.records) {
        const evidence = buildBootstrapEvidence(record, logsByRecord);
        const proposal = buildBootstrapProposal(
          record,
          evidence,
          snapshotLogs,
          report.sourceSystemId,
          report.targetSystemId,
        );
        const priorReview = evidenceStorage.priorReviews.find((review) =>
          review.identity.systemId === record.systemId &&
            review.identity.externalId === record.externalId
        );
        const retained = planEngineSyncBootstrapReviewHandoff({
          previous: priorReview,
          evidence,
          proposal,
          outcome: record.outcome,
          sourcePollingRunId: report.sourcePollingRunId,
          targetPollingRunId: report.targetPollingRunId,
        });
        outcomes.push({
          bootstrapRunId: report.bootstrapRunId,
          identity: {
            systemId: record.systemId,
            externalId: record.externalId,
          },
          outcome: record.outcome,
          reason: record.reason,
          candidateRecordIds: record.candidateIds,
          evidence,
          proposal: retained.outcomeProposal,
        });
        if (retained.reviewCase !== undefined) {
          reviewCases.push({
            reviewCaseId: randomUUID(),
            bootstrapRunId: report.bootstrapRunId,
            identity: {
              systemId: record.systemId,
              externalId: record.externalId,
            },
            reason: record.reason,
            candidateRecordIds: record.candidateIds,
            evidence,
            proposal: retained.reviewCase.proposal,
            outcome: record.outcome,
            requiredForActivation: retained.reviewCase.requiredForActivation,
            state: retained.reviewCase.state,
            decision: retained.reviewCase.decision,
            decisionReason: retained.reviewCase.decisionReason,
            reviewer: retained.reviewCase.reviewer,
            decidedAt: retained.reviewCase.decidedAt,
            sourcePollingRunId: retained.reviewCase.sourcePollingRunId,
            targetPollingRunId: retained.reviewCase.targetPollingRunId,
            approvalValid: retained.reviewCase.approvalValid,
          });
        }
      }
      const persisted = storage.persistRefresh({
        bootstrapRunId: report.bootstrapRunId,
        sourcePollingRunId: report.sourcePollingRunId,
        targetPollingRunId: report.targetPollingRunId,
        status: resolveEngineSyncBootstrapReviewPhase({
          sourcePollingRunId: report.sourcePollingRunId,
          targetPollingRunId: report.targetPollingRunId,
          reviewCases: reviewCases.filter(
            ({ requiredForActivation }) => requiredForActivation,
          ).map((reviewCase) => ({
            outcome: reviewCase.outcome,
            state: reviewCase.state,
            snapshotStatus: 'CURRENT',
            approvalValid: reviewCase.approvalValid,
            sourcePollingRunId: reviewCase.sourcePollingRunId,
            targetPollingRunId: reviewCase.targetPollingRunId,
          })),
        }),
        report: { ...report },
        outcomes,
        reviewCases,
      });
      if (persisted instanceof Promise) {
        throw new Error('Synchronous Bootstrap storage returned a Promise');
      }
    })();
  }

  public getLatestSyncBootstrapRun(
    processName: string,
  ): PersistedSyncBootstrapRun | undefined {
    const loaded = getSelectedSyncStorageCapabilities(this)
      .bootstrap.loadLatest({ processName });
    if (loaded instanceof Promise) {
      throw new Error('Synchronous Bootstrap storage returned a Promise');
    }
    return loaded.kind === 'MISSING'
      ? undefined
      : {
          id: loaded.value.bootstrapRunId,
          syncRunId: loaded.value.syncRunId,
          status: loaded.value.status,
        };
  }

  public getSyncBootstrapSnapshots(
    bootstrapRunId: string,
  ): PersistedSyncBootstrapSnapshots | undefined {
    const loaded = getSelectedSyncStorageCapabilities(this)
      .bootstrap.loadSnapshots({ bootstrapRunId });
    if (loaded instanceof Promise) {
      throw new Error('Synchronous Bootstrap storage returned a Promise');
    }
    return loaded.kind === 'MISSING' ? undefined : { ...loaded.value };
  }

  public isSyncBootstrapRequired(processName: string): boolean {
    const loaded = getSelectedSyncStorageCapabilities(this)
      .bootstrap.loadRequirement({ processName });
    if (loaded instanceof Promise) {
      throw new Error('Synchronous Bootstrap storage returned a Promise');
    }
    return engineSyncBootstrapRequired({
      policy: loaded.policy,
      latestStatus: loaded.latestStatus,
      hasActiveRun: loaded.latestStatus !== undefined &&
        ['BOOTSTRAPPING', 'AWAITING_REVIEW', 'AWAITING_ACTIVATION']
          .includes(loaded.latestStatus),
      hasSuccessfulRun: loaded.hasSuccessfulRun,
    });
  }

  public async checkpointSyncBootstrapActivation<Result>(
    operation: () => Result | Promise<Result>,
  ): Promise<
    | { readonly kind: 'COMPLETED'; readonly value: Result }
    | { readonly kind: 'ROLLED_BACK'; readonly error: unknown }
  > {
    const savepoint = 'bridgekit_sync_bootstrap_activation';
    this.database.exec(`SAVEPOINT ${savepoint}`);
    try {
      const value = await operation();
      this.database.exec(`RELEASE SAVEPOINT ${savepoint}`);
      return { kind: 'COMPLETED', value };
    } catch (error) {
      try {
        this.database.exec(`ROLLBACK TO SAVEPOINT ${savepoint}`);
        this.database.exec(`RELEASE SAVEPOINT ${savepoint}`);
      } catch (recoveryError) {
        throw new AggregateError(
          [error, recoveryError],
          'Bootstrap activation checkpoint recovery failed',
          { cause: recoveryError },
        );
      }
      return { kind: 'ROLLED_BACK', error };
    }
  }

  public recordSyncProcess(
    input: RecordSyncProcessInput,
  ): void {
    if (input.createTrigger) {
      this.tar.logTrigger(
        input.transactionId,
        input.sourceSystem,
        input.eventType,
        input.sourceId,
        input.payload,
      );
      return;
    }
    const updated = this.database.prepare(`
      UPDATE triggers
      SET raw_payload = ?
      WHERE id = ? AND status = 'pending'
    `).run(JSON.stringify(input.payload), input.transactionId);
    if (updated.changes !== 1) {
      throw new Error(
        `Sync Process Trigger ${input.transactionId} is not pending`,
      );
    }
  }

  public completeSyncProcess(
    input: CompleteSyncProcessInput,
  ): void {
    const storage = getSelectedSyncStorageCapabilities(this);
    const loaded = storage.syncOccurrence.loadFinalization({
      triggerId: input.transactionId,
    });
    if (loaded instanceof Promise) {
      throw new Error('Synchronous occurrence storage returned a Promise');
    }
    if (
      loaded.kind === 'MISSING' ||
      loaded.value.completedAt !== null
    ) return;
    const finalized = storage.syncOccurrence.finalize({
      syncRunId: loaded.value.syncRunId,
      phase: planEngineSyncOccurrenceFinalization({
        hasPendingManualReview: loaded.value.hasPendingManualReview,
        hasIncompleteAction: loaded.value.hasIncompleteAction,
      }),
    });
    if (finalized instanceof Promise) {
      throw new Error('Synchronous occurrence storage returned a Promise');
    }
    if (finalized.kind === 'CONFLICT') {
      throw new Error(
        `Sync Run ${loaded.value.syncRunId} is no longer actively leased`,
      );
    }
    const released = storage.schedule.completeOccurrence({
      processName: loaded.value.processName,
      syncRunId: loaded.value.syncRunId,
    });
    if (released instanceof Promise) {
      throw new Error('Synchronous schedule storage returned a Promise');
    }
    if (released.kind === 'CONFLICT') {
      throw new Error(
        `Schedule did not release active Sync Run ${loaded.value.syncRunId}`,
      );
    }
  }

  public advanceSyncBootstrapIfReady(bootstrapRunId: string): void {
    const storage = getSelectedSyncStorageCapabilities(this).bootstrap;
    const snapshots = storage.loadSnapshots({ bootstrapRunId });
    if (snapshots instanceof Promise) {
      throw new Error('Synchronous Bootstrap storage returned a Promise');
    }
    if (snapshots.kind === 'MISSING') return;
    const reviewCases = storage.loadActivationReviewState({ bootstrapRunId });
    if (reviewCases instanceof Promise) {
      throw new Error('Synchronous Bootstrap storage returned a Promise');
    }
    const advanced = storage.setPhase({
      bootstrapRunId,
      phase: resolveEngineSyncBootstrapReviewPhase({
        ...snapshots.value,
        reviewCases,
      }),
    });
    if (advanced instanceof Promise) {
      throw new Error('Synchronous Bootstrap storage returned a Promise');
    }
  }

  public listLatestSyncLogs(
    systemId: string,
    entityId: string,
  ): PersistedSyncLog[] {
    return this.database.prepare(`
      WITH latest_poll AS (
        SELECT id
        FROM polling_runs
        WHERE system_id = ? AND entity_id = ? AND status = 'SUCCESS'
        ORDER BY completed_at DESC, started_at DESC, rowid DESC
        LIMIT 1
      )
      SELECT
        id, system_id, external_id, identifier, payload,
        transfer_projection, observation_metadata, polling_run_id
      FROM sync_logs
      WHERE polling_run_id = (
        SELECT id FROM latest_poll
      )
      ORDER BY external_id
    `).all(systemId, entityId) as PersistedSyncLog[];
  }

  public listSyncLogsForPollingRun(
    pollingRunId: string,
    systemId: string,
    entityId: string,
  ): PersistedSyncLog[] {
    return this.database.prepare(`
      SELECT
        id, system_id, external_id, identifier, payload,
        transfer_projection, observation_metadata, polling_run_id
      FROM sync_logs
      WHERE polling_run_id = ?
        AND system_id = ?
        AND entity_id = ?
      ORDER BY external_id
    `).all(
      pollingRunId,
      systemId,
      entityId,
    ) as PersistedSyncLog[];
  }

  public getLatestCompletePollingRunId(
    systemId: string,
    entityId: string,
  ): string | undefined {
    const pollingRun = this.database.prepare(`
      SELECT id
      FROM polling_runs
      WHERE system_id = ? AND entity_id = ? AND status = 'SUCCESS'
      ORDER BY completed_at DESC, started_at DESC, rowid DESC
      LIMIT 1
    `).get(systemId, entityId) as { id: string } | undefined;
    return pollingRun?.id;
  }

  public getCompletedPollingRun(
    systemId: string,
    entityId: string,
    syncRunId: string,
  ): { pollingRunId: string; recordCount: number } | undefined {
    const completed = this.database.prepare(`
      SELECT id, record_count
      FROM polling_runs
      WHERE system_id = ?
        AND entity_id = ?
        AND sync_run_id = ?
        AND status = 'SUCCESS'
      LIMIT 1
    `).get(systemId, entityId, syncRunId) as
      | { id: string; record_count: number }
      | undefined;
    return completed === undefined
      ? undefined
      : {
          pollingRunId: completed.id,
          recordCount: completed.record_count,
        };
  }

  public findReconciliationIdentity(
    entityId: string,
    log: PersistedSyncLog,
    state: ReconciliationState | 'ACTIVE' | 'ARCHIVED',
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
  ): boolean {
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
      return false;
    }
    const reusable = this.database.prepare(`
      SELECT id, state, identifier
      FROM mappings
      WHERE entity_id = ?
        AND system_id = ?
        AND external_id = ?
        AND internal_id = ?
        AND (
          (? = 'MAPPED'
            AND state IN ('PENDING_MANUAL_REVIEW', 'UNMAPPED', 'ARCHIVED'))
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
        return false;
      }
      this.database.prepare(`
        UPDATE mappings
        SET state = ?, identifier = ?, archived_at = NULL,
            updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(state, log.identifier, reusable.id);
      return true;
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
    return true;
  }

  public upsertDesiredProjection(
    entityId: string,
    desired: ReconciliationDesiredProjection,
  ): boolean {
    const { log } = desired;
    const observationMetadata = parseObservationMetadata(
      log.observation_metadata,
    );
    const sourceVersion = sourceVersionFromObservation(observationMetadata);
    const observed = desired.desireGeneration !== undefined
      ? { accepted: true, generation: desired.desireGeneration, superseded: false }
      : observationMetadata === undefined
      ? undefined
      : this.recordDesireObservation({
          entityId,
          internalId: desired.internalId,
          sourceSystemId: log.system_id,
          sourceExternalId: log.external_id,
          targetSystemId: desired.targetSystemId,
          ...(sourceVersion === undefined ? {} : { sourceVersion }),
          observedAt: new Date().toISOString(),
          completeSnapshot: true,
          desiredSignature: JSON.stringify({
            sourcePresent: desired.sourcePresent,
            projection: desired.projection,
          }),
        });
    if (observed?.accepted === false) return false;
    if (desired.desireGeneration !== undefined) {
      const bound = this.database.prepare(`
        UPDATE desire_observations
        SET internal_id = ?, updated_at = CURRENT_TIMESTAMP
        WHERE entity_id = ?
          AND source_system_id = ?
          AND source_external_id = ?
          AND target_system_id = ?
          AND generation = ?
          AND (internal_id IS NULL OR internal_id = ?)
      `).run(
        desired.internalId,
        entityId,
        log.system_id,
        log.external_id,
        desired.targetSystemId,
        desired.desireGeneration,
        desired.internalId,
      );
      if (bound.changes !== 1) {
        return false;
      }
    }
    getSyncEngineIdentityState(this).updateDesiredProjection({
      entityId,
      internalId: desired.internalId,
      sourceSystemId: log.system_id,
      sourceExternalId: log.external_id,
      targetSystemId: desired.targetSystemId,
      projection: desired.projection,
      sourcePresent: desired.sourcePresent,
      pollingRunId: log.polling_run_id,
      ...(sourceVersion === undefined
        ? {}
        : {
            sourceVersionKind: sourceVersion.kind,
            sourceVersion: sourceVersion.value,
          }),
      desireGeneration: observed?.generation ?? 1,
      ...(desired.deliveredProjection === undefined
        ? {}
        : { deliveredProjection: desired.deliveredProjection }),
    });
    return true;
  }

  public recordDesireObservation(
    observation: DesireObservation,
  ): DesireObservationResult {
    const current = this.database.prepare(`
      SELECT
        internal_id, source_version_kind, source_version, observed_at,
        complete_snapshot, desired_signature, generation
      FROM desire_observations
      WHERE entity_id = ?
        AND source_system_id = ?
        AND source_external_id = ?
        AND target_system_id = ?
    `).get(
      observation.entityId,
      observation.sourceSystemId,
      observation.sourceExternalId,
      observation.targetSystemId,
    ) as {
      internal_id: string | null;
      source_version_kind: 'timestamp' | 'integer' | null;
      source_version: string | null;
      observed_at: string;
      complete_snapshot: number;
      desired_signature: string;
      generation: number;
    } | undefined;

    if (current === undefined) {
      const inserted = this.database.prepare(`
        INSERT INTO desire_observations (
          entity_id, internal_id, source_system_id, source_external_id,
          target_system_id, source_version_kind, source_version, observed_at,
          complete_snapshot, desired_signature, generation
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
        ON CONFLICT (
          entity_id, source_system_id, source_external_id, target_system_id
        ) DO NOTHING
      `).run(
        observation.entityId,
        observation.internalId ?? null,
        observation.sourceSystemId,
        observation.sourceExternalId,
        observation.targetSystemId,
        observation.sourceVersion?.kind ?? null,
        observation.sourceVersion?.value ?? null,
        observation.observedAt,
        observation.completeSnapshot ? 1 : 0,
        observation.desiredSignature,
      );
      if (inserted.changes === 0) {
        return this.recordDesireObservation(observation);
      }
      return { accepted: true, generation: 1, superseded: false };
    }

    if (
      current.internal_id !== null &&
      observation.internalId !== undefined &&
      current.internal_id !== observation.internalId
    ) {
      return {
        accepted: false,
        generation: current.generation,
        superseded: false,
      };
    }
    if (
      observation.sourceVersion !== undefined &&
      current.source_version_kind !== null &&
      current.source_version !== null
    ) {
      if (observation.sourceVersion.kind !== current.source_version_kind) {
        return {
          accepted: false,
          generation: current.generation,
          superseded: false,
        };
      }
      const comparison = compareSourceVersions(
        observation.sourceVersion,
        {
          kind: current.source_version_kind,
          value: current.source_version,
        },
      );
      if (
        comparison === 0 &&
        current.desired_signature === observation.desiredSignature &&
        (
          current.internal_id === null ||
          observation.internalId === undefined ||
          current.internal_id === observation.internalId
        )
      ) {
        if (
          observation.internalId !== undefined &&
          current.internal_id === null
        ) {
          this.database.prepare(`
            UPDATE desire_observations
            SET internal_id = ?, updated_at = CURRENT_TIMESTAMP
            WHERE entity_id = ?
              AND source_system_id = ?
              AND source_external_id = ?
              AND target_system_id = ?
              AND generation = ?
          `).run(
            observation.internalId,
            observation.entityId,
            observation.sourceSystemId,
            observation.sourceExternalId,
            observation.targetSystemId,
            current.generation,
          );
        }
        return {
          accepted: true,
          generation: current.generation,
          superseded: false,
        };
      }
      if (
        comparison <= 0
      ) {
        return {
          accepted: false,
          generation: current.generation,
          superseded: false,
        };
      }
    } else if (
      observation.sourceVersion === undefined &&
      !observation.completeSnapshot
    ) {
      if (
        current.complete_snapshot === 0 &&
        current.source_version_kind === null
      ) {
        return this.updateAcceptedDesireObservation(observation, current);
      }
      return {
        accepted: false,
        generation: current.generation,
        superseded: false,
      };
    } else if (
      observation.sourceVersion !== undefined &&
      (current.source_version === null ||
        current.source_version_kind === null) &&
      current.complete_snapshot === 1 &&
      observation.sourceVersion.kind === 'timestamp' &&
      Date.parse(observation.sourceVersion.value) <=
        Date.parse(current.observed_at)
    ) {
      return {
        accepted: false,
        generation: current.generation,
        superseded: false,
      };
    }

    return this.updateAcceptedDesireObservation(observation, current);
  }

  private updateAcceptedDesireObservation(
    observation: DesireObservation,
    current: {
      source_version_kind: 'timestamp' | 'integer' | null;
      source_version: string | null;
      desired_signature: string;
      generation: number;
    },
  ): DesireObservationResult {
    const superseded = current.desired_signature !== observation.desiredSignature;
    const generation = current.generation + (superseded ? 1 : 0);
    const updated = this.database.prepare(`
      UPDATE desire_observations
      SET
        internal_id = COALESCE(?, internal_id),
        source_version_kind = ?,
        source_version = ?,
        observed_at = ?,
        complete_snapshot = ?,
        desired_signature = ?,
        generation = ?,
        updated_at = CURRENT_TIMESTAMP
      WHERE entity_id = ?
        AND source_system_id = ?
        AND source_external_id = ?
        AND target_system_id = ?
        AND generation = ?
        AND desired_signature = ?
        AND COALESCE(source_version_kind, '') = COALESCE(?, '')
        AND COALESCE(source_version, '') = COALESCE(?, '')
    `).run(
      observation.internalId ?? null,
      observation.sourceVersion?.kind ?? null,
      observation.sourceVersion?.value ?? null,
      observation.observedAt,
      observation.completeSnapshot ? 1 : 0,
      observation.desiredSignature,
      generation,
      observation.entityId,
      observation.sourceSystemId,
      observation.sourceExternalId,
      observation.targetSystemId,
      current.generation,
      current.desired_signature,
      current.source_version_kind,
      current.source_version,
    );
    if (updated.changes === 0) {
      return this.recordDesireObservation(observation);
    }
    if (superseded) {
      this.supersedeObsoleteActions(observation, generation);
    }
    return { accepted: true, generation, superseded };
  }

  public linkActionToDesire(identity: DesireActionIdentity): void {
    this.tarStorage.linkActionToDesire(identity);
  }

  public linkActionToCurrentDesire(
    transactionId: string,
    actionIndex: number,
    entityId: string,
    internalId: string,
    targetSystemId: string,
  ): boolean {
    return this.tarStorage.linkActionToCurrentDesire(
      transactionId,
      actionIndex,
      entityId,
      internalId,
      targetSystemId,
    );
  }

  public isActionEligibleForDelivery(actionId: string): boolean {
    return this.tarStorage.isActionEligibleForDelivery(actionId);
  }

  private supersedeObsoleteActions(
    observation: DesireObservation,
    generation: number,
  ): void {
    this.database.prepare(`
      UPDATE actions
      SET
        status = 'SUPERSEDED',
        delivery_error = 'SUPERSEDED: newer desired state is authoritative'
      WHERE desire_entity_id = ?
        AND desire_source_system_id = ?
        AND desire_source_external_id = ?
        AND desire_target_system_id = ?
        AND desire_generation < ?
        AND status = 'PENDING'
        AND NOT EXISTS (
          SELECT 1
          FROM action_delivery_attempts
          WHERE action_delivery_attempts.action_id = actions.id
            AND action_delivery_attempts.id = (
              SELECT latest.id
              FROM action_delivery_attempts AS latest
              WHERE latest.action_id = actions.id
              ORDER BY latest.attempt_number DESC, latest.rowid DESC
              LIMIT 1
            )
            AND action_delivery_attempts.ambiguous = 1
        )
    `).run(
      observation.entityId,
      observation.sourceSystemId,
      observation.sourceExternalId,
      observation.targetSystemId,
      generation,
    );
  }

  public updateDeliveredProjection(
    entityId: string,
    internalId: string,
    targetSystem: string,
    projection: Readonly<Record<string, unknown>>,
  ): void {
    getSyncEngineIdentityState(this).recordDeliveredProjection({
      entityId,
      internalId,
      targetSystemId: targetSystem,
      projection,
    });
  }

  public markDesiredProjectionsAbsent(
    entityId: string,
    sourceSystemId: string,
    targetSystemId: string,
    pollingRunId: string,
    presentExternalIds: readonly string[],
  ): void {
    const placeholders = presentExternalIds.map(() => '?').join(', ');
    const presenceFilter = placeholders.length === 0
      ? ''
      : `AND source_external_id NOT IN (${placeholders})`;
    this.database.prepare(`
      UPDATE desired_projections
      SET
        source_present = 0,
        polling_run_id = ?,
        updated_at = CURRENT_TIMESTAMP
      WHERE entity_id = ?
        AND source_system_id = ?
        AND target_system_id = ?
        ${presenceFilter}
    `).run(
      pollingRunId,
      entityId,
      sourceSystemId,
      targetSystemId,
      ...presentExternalIds,
    );
  }

  public replaceReconciliationMapping(
    entityId: string,
    log: PersistedSyncLog,
    internalId: string,
  ): void {
    this.replaceMapping(
      entityId,
      internalId,
      log.system_id,
      log.external_id,
    );
  }

  public archiveSupersededReconciliationMappings(
    entityId: string,
    logs: readonly PersistedSyncLog[],
    desiredMappings: ReadonlyMap<string, readonly ReconciliationMappingUpdate[]>,
    outcomes: ReadonlyMap<string, ReconciliationState>,
  ): number {
    let affectedRows = 0;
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
      for (const mappingId of selectEngineSupersededMappingIds(
        superseded.map((mapping) => ({
          id: mapping.id,
          internalId: mapping.internal_id,
        })),
        desiredActive,
        outcomes.has(log.id),
      )) {
        affectedRows += archive.run(mappingId).changes;
      }
    }
    return affectedRows;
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
}
