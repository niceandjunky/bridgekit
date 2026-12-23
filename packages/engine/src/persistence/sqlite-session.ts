// SPDX-License-Identifier: Apache-2.0
import {
  randomUUID
} from 'crypto';
import type {
  DatabaseConnectionPort
} from '../domain/database-connection-port.js';
import type {
  SyncPersistenceModule
} from '../contracts/sync-persistence.js';
import {
  runAsyncEntityPersistenceMigrations,
  type AsyncEntityPersistenceContribution
} from '../contracts/entity-persistence.js';
import type {
  AsyncEntityPersistenceDatabase,
  AsyncEntityPersistenceSession
} from './contracts/entity-persistence.js';
import {
  createSqliteSyncStorageCapabilities
} from './sqlite-sync-storage.js';
import type {
  AppPersistence,
  AsyncAppPersistence,
  AsyncAppPersistenceSession,
  AsyncAppPersistenceTransaction,
  AsyncPersistenceModule,
  SyncObservability,
  TarPersistence
} from './app-persistence-contract.js';
import {
  createEngineTarPersistenceEffects,
  registerAsyncEngineTar
} from './engine-tar.js';
import type {
  AsyncEngineTar,
  EngineTarStorage
} from './engine-tar.js';
import {
  getAsyncEngineIdentityState,
  registerAsyncEngineIdentityState
} from './engine-identity-state.js';
import type {
  AsyncEngineIdentityPersistenceEffects,
  AsyncEngineMappingPersistenceEffects,
  EngineCanonicalIdentityCandidate,
  EngineDesiredProjectionState,
  EngineMappedTargetCandidate,
  EngineTargetMappingCandidate,
  LoadMappedTargetStateInput,
  PersistDeliveredProjectionInput,
  PersistDesiredProjectionInput,
  ResolveCanonicalIdentityInput,
  ResolveTargetMappingInput,
  SyncEngineMappingPersistenceEffects
} from './engine-identity-state.js';
import {
  createAsyncEngineSyncLifecyclePersistenceEffects,
  registerAsyncEngineSyncLifecycle
} from './engine-sync-lifecycle.js';
import {
  registerSelectedSyncStorageCapabilities
} from './sync-storage-capabilities.js';
import {
  getAsyncEngineRetention,
  registerAsyncEngineRetention,
  type AsyncEngineRetentionPersistenceEffects,
  type SyncEngineRetentionPersistenceEffects
} from './engine-retention.js';
import {
  hasSqlitePersistenceOperations
} from './sqlite-shared.js';
import type {
  SqliteAsyncOperation
} from './sqlite-shared.js';
import type {
  SqliteDatabase,
  SqlitePersistenceStorage,
} from './sqlite-shared.js';

export interface SqliteSessionPersistence
  extends AppPersistence, SqliteAsyncSessionPersistence {
  loadCanonicalIdentityCandidates(
    input: ResolveCanonicalIdentityInput,
  ): readonly EngineCanonicalIdentityCandidate[];
  loadTargetMappingCandidates(
    input: ResolveTargetMappingInput,
  ): readonly EngineTargetMappingCandidate[];
  loadMappedTargetCandidates(
    input: LoadMappedTargetStateInput,
  ): readonly EngineMappedTargetCandidate[];
  persistDeliveredProjection(input: PersistDeliveredProjectionInput): void;
  loadDesiredProjectionState(
    entityId: string,
    internalId: string,
    targetSystemId: string,
  ): EngineDesiredProjectionState | undefined;
  persistDesiredProjection(input: PersistDesiredProjectionInput): void;
  engineRetentionPersistenceEffects(): SyncEngineRetentionPersistenceEffects;
}

export interface SqliteAsyncSessionPersistence
  extends SqlitePersistenceStorage {
  transaction<Result>(operation: () => Result): () => Result;
  checkHealth(): void;
  close(): void;
}

export class SessionAppPersistenceOperations
implements AsyncAppPersistenceTransaction {
  private readonly engineTar: AsyncEngineTar;
  public readonly tar: AsyncPersistenceModule<TarPersistence>;
  public readonly sync: AsyncPersistenceModule<SyncPersistenceModule>;

  public constructor(
    protected readonly persistence: SqliteSessionPersistence,
    private readonly transactionDatabase?: AsyncEntityPersistenceDatabase,
  ) {
    this.tar = asAsyncPersistenceModule(persistence.tar);
    this.sync = asAsyncPersistenceModule(persistence.sync);
    registerAsyncEngineIdentityState(this, {
      effects: this.engineIdentityPersistenceEffects(),
    });
    registerAsyncEngineSyncLifecycle(this, {
      effects:
        createAsyncEngineSyncLifecyclePersistenceEffects(this.sync),
    });
    registerAsyncEngineRetention(this, {
      effects: () =>
        createAsyncSqliteEngineRetentionPersistenceEffects(
          this.persistence.engineRetentionPersistenceEffects(),
        ),
    });
    registerSelectedSyncStorageCapabilities(
      this,
      createSqliteSyncStorageCapabilities(this.persistence),
    );
    this.engineTar = registerAsyncEngineTar(this, {
      transaction: (operation) => this.runEngineTarTransaction((storage) =>
        operation(storage)),
    });
  }

  private engineIdentityPersistenceEffects(
  ): AsyncEngineIdentityPersistenceEffects {
    if (
      this.transactionDatabase === undefined &&
      !isDatabaseConnection(this.persistence)
    ) {
      throw new Error(
        'SQLite Engine identity state requires a database connection',
      );
    }
    return {
      loadCanonicalIdentityCandidates: (input) =>
        this.loadCanonicalIdentityCandidates(input),
      loadTargetMappingCandidates: (input) =>
        this.loadTargetMappingCandidates(input),
      loadMappedTargetCandidates: (input) =>
        this.loadMappedTargetCandidates(input),
      mappingPersistence: this.transactionDatabase === undefined
        ? sqliteSyncMappingPersistenceEffects(this.persistence)
        : sqliteAsyncMappingPersistenceEffects(this.transactionDatabase),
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
    };
  }
  protected runEngineTarTransaction<Result>(
    operation: (storage: EngineTarStorage) => Promise<Result>,
  ): Promise<Result> {
    return asyncPersistenceOperation(() => operation(this.engineTarStorage()));
  }

  protected engineTarStorage(): EngineTarStorage {
    return createEngineTarPersistenceEffects(this.tar, {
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
      ) => asyncPersistenceOperation(() =>
        claimSqliteWebhookDeduplication(
          this.persistence,
          sourceSystem,
          sourceId,
          expiresBefore,
        )),
    });
  }

  public transaction<Result>(
    operation: (
      transaction: AsyncAppPersistenceTransaction,
    ) => Promise<Result>,
  ): Promise<Result> {
    if (this.transactionDatabase === undefined) {
      throw new Error(
        'Async transaction adapter is not configured',
      );
    }
    return operation(this);
  }

  public execute<
    Row extends Record<string, unknown> = Record<string, unknown>,
  >(
    sql: string,
    parameters: readonly unknown[] = [],
  ): Promise<{ rows: Row[]; affectedRows: number }> {
    if (this.transactionDatabase === undefined) {
      throw new Error('Async transaction execute adapter is not configured');
    }
    return this.transactionDatabase.execute<Row>(sql, parameters);
  }

  public resolveCanonicalIdentity(
    entityId: string,
    systemId: string,
    externalId: string,
  ): Promise<string | undefined> {
    return getAsyncEngineIdentityState(this).resolveCanonicalIdentity({
      entityId,
      systemId,
      externalId,
    });
  }

  public resolveMapping(
    entityId: string,
    internalId: string,
    targetSystem: string,
  ): Promise<string | undefined> {
    return getAsyncEngineIdentityState(this).resolveTargetMapping({
      entityId,
      internalId,
      targetSystemId: targetSystem,
    });
  }

  public getMappedTargetState(
    entityId: string,
    internalId: string,
    targetSystem: string,
  ): Promise<{
    externalId: string;
    deliveredProjection: Record<string, unknown> | undefined;
  } | undefined> {
    return getAsyncEngineIdentityState(this).loadMappedTargetState({
      entityId,
      internalId,
      targetSystemId: targetSystem,
    });
  }

  public loadCanonicalIdentityCandidates(
    input: ResolveCanonicalIdentityInput,
  ): Promise<readonly EngineCanonicalIdentityCandidate[]> {
    return asyncPersistenceOperation(() =>
      this.persistence.loadCanonicalIdentityCandidates(input));
  }

  public loadTargetMappingCandidates(
    input: ResolveTargetMappingInput,
  ): Promise<readonly EngineTargetMappingCandidate[]> {
    return asyncPersistenceOperation(() =>
      this.persistence.loadTargetMappingCandidates(input));
  }

  public loadMappedTargetCandidates(
    input: LoadMappedTargetStateInput,
  ): Promise<readonly EngineMappedTargetCandidate[]> {
    return asyncPersistenceOperation(() =>
      this.persistence.loadMappedTargetCandidates(input));
  }

  public replaceMapping(
    entityId: string,
    internalId: string,
    targetSystem: string,
    externalId: string,
  ): Promise<void> {
    return getAsyncEngineIdentityState(this).replaceMapping({
      entityId,
      internalId,
      systemId: targetSystem,
      externalId,
    });
  }

  public updateDeliveredProjection(
    entityId: string,
    internalId: string,
    targetSystem: string,
    projection: Readonly<Record<string, unknown>>,
  ): Promise<void> {
    return getAsyncEngineIdentityState(this).recordDeliveredProjection({
      entityId,
      internalId,
      targetSystemId: targetSystem,
      projection,
    });
  }

  public persistDeliveredProjection(
    input: PersistDeliveredProjectionInput,
  ): Promise<void> {
    return asyncPersistenceOperation(() =>
      this.persistence.persistDeliveredProjection(input));
  }

  public archiveMapping(
    entityId: string,
    internalId: string,
    targetSystem: string,
  ): Promise<void> {
    return getAsyncEngineIdentityState(this).archiveMapping({
      entityId,
      internalId,
      systemId: targetSystem,
    });
  }

  public archiveMappingByExternalId(
    entityId: string,
    targetSystem: string,
    externalId: string,
  ): Promise<void> {
    return getAsyncEngineIdentityState(this).archiveMappingByExternalId({
      entityId,
      systemId: targetSystem,
      externalId,
    });
  }

  public loadDesiredProjectionState(
    entityId: string,
    internalId: string,
    targetSystem: string,
  ) {
    return asyncPersistenceOperation(() =>
      this.persistence.loadDesiredProjectionState(
        entityId,
        internalId,
        targetSystem,
      ));
  }

  public persistDesiredProjection(
    input: PersistDesiredProjectionInput,
  ): Promise<void> {
    return asyncPersistenceOperation(() =>
      this.persistence.persistDesiredProjection(input));
  }

  public deleteExpiredRecords(retentionDays: number): Promise<number> {
    return getAsyncEngineRetention(this).cleanupTar({
      tarRetentionDays: retentionDays,
      syncRetentionDays: retentionDays,
    });
  }

  public deleteExpiredSyncRecords(retentionDays: number): Promise<number> {
    return getAsyncEngineRetention(this).cleanupSync({
      tarRetentionDays: retentionDays,
      syncRetentionDays: retentionDays,
    });
  }

  public getSyncObservability(): Promise<SyncObservability> {
    return asyncPersistenceOperation(() =>
      this.persistence.getSyncObservability());
  }
}

export class SessionAppPersistence
  extends SessionAppPersistenceOperations
  implements AsyncAppPersistence {
  public readonly driver: AsyncAppPersistenceSession['dialect'];
  #closed = false;
  private readonly transactionSession: AsyncAppPersistenceSession;

  public constructor(
    private readonly session: AsyncAppPersistenceSession,
    persistence: AppPersistence,
  ) {
    super(persistence as SqliteSessionPersistence);
    this.driver = session.dialect;
    this.transactionSession = session instanceof
        SqliteAsyncAppPersistenceSession
      ? session
      : isDatabaseConnection(persistence)
        ? new SqliteAsyncAppPersistenceSession(persistence)
        : session;
  }

  public get open(): boolean {
    return !this.#closed && this.sessionPersistence.open;
  }

  protected runEngineTarTransaction<Result>(
    operation: (storage: EngineTarStorage) => Promise<Result>,
  ): Promise<Result> {
    return this.transactionSession.transaction((transaction) => {
      const operations = new SessionAppPersistenceOperations(
        this.sessionPersistence,
        transaction,
      );
      return operation(operations.engineTarStorage());
    });
  }

  public transaction<Result>(
    operation: (
      transaction: AsyncAppPersistenceTransaction,
    ) => Promise<Result>,
  ): Promise<Result> {
    return this.transactionSession.transaction((transaction) => {
      const operations = new SessionAppPersistenceOperations(
        this.sessionPersistence,
        transaction,
      );
      return operation(operations);
    });
  }

  public execute<
    Row extends Record<string, unknown> = Record<string, unknown>,
  >(
    sql: string,
    parameters: readonly unknown[] = [],
  ): Promise<{ rows: Row[]; affectedRows: number }> {
    return this.session.execute<Row>(sql, parameters);
  }

  public migrate(
    contribution: AsyncEntityPersistenceContribution,
    registry?: unknown,
  ): Promise<void> {
    return runAsyncEntityPersistenceMigrations(
      this.session,
      contribution,
      registry,
    );
  }

  public async checkHealth(): Promise<{
    dialect: AsyncAppPersistenceSession['dialect'];
    healthy: true;
  }> {
    return this.session.health();
  }

  public async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    try {
      await this.transactionSession.close();
      if (this.transactionSession !== this.session) {
        await this.session.close();
      }
    } finally {
      if (this.sessionPersistence.open) {
        this.sessionPersistence.close();
      }
    }
  }

  private get sessionPersistence(): SqliteSessionPersistence {
    return this.persistence;
  }
}

export function isDatabaseConnection(
  persistence: DatabaseConnectionPort,
): persistence is SqliteSessionPersistence {
  return hasSqlitePersistenceOperations(persistence);
}

export function sqliteSyncMappingPersistenceEffects(
  database: SqliteSessionPersistence | SqliteDatabase,
): SyncEngineMappingPersistenceEffects {
  return {
    mode: 'sync',
    transaction: (operation) => database.transaction(() => {
      operation({
        loadActiveMappings: (input) => {
          return database.prepare(`
            SELECT id, internal_id AS internalId, external_id AS externalId
            FROM mappings
            WHERE entity_id = ?
              AND system_id = ?
              AND (internal_id = ? OR external_id = ?)
              AND state = 'MAPPED'
          `).all(
            input.entityId,
            input.systemId,
            input.internalId,
            input.externalId,
          ) as Array<{
            id: string;
            internalId: string;
            externalId: string;
          }>;
        },
        loadActiveMappingsForArchival: (input) => {
          const byCanonicalReference = 'internalId' in input;
          return database.prepare(`
            SELECT id, internal_id AS internalId, external_id AS externalId
            FROM mappings
            WHERE entity_id = ?
              AND system_id = ?
              AND ${byCanonicalReference ? 'internal_id' : 'external_id'} = ?
              AND state = 'MAPPED'
          `).all(
            input.entityId,
            input.systemId,
            byCanonicalReference ? input.internalId : input.externalId,
          ) as Array<{
            id: string;
            internalId: string;
            externalId: string;
          }>;
        },
        archiveMappings: (mappingIds) => {
          const archive = database.prepare(`
            UPDATE mappings
            SET
              state = 'ARCHIVED',
              updated_at = CURRENT_TIMESTAMP,
              archived_at = CURRENT_TIMESTAMP
            WHERE id = ?
          `);
          for (const mappingId of mappingIds) {
            archive.run(mappingId);
          }
        },
        loadInactiveMapping: (input) => {
          return database.prepare(`
            SELECT id
            FROM mappings
            WHERE entity_id = ?
              AND system_id = ?
              AND internal_id = ?
              AND external_id = ?
              AND state <> 'MAPPED'
            LIMIT 1
          `).get(
            input.entityId,
            input.systemId,
            input.internalId,
            input.externalId,
          ) as { id: string } | undefined;
        },
        reactivateMapping: (mappingId) => {
          database.prepare(`
            UPDATE mappings
            SET state = 'MAPPED',
                updated_at = CURRENT_TIMESTAMP,
                archived_at = NULL
            WHERE id = ?
          `).run(mappingId);
        },
        insertMapping: (input) => {
          database.prepare(`
            INSERT INTO mappings (
              id, entity_id, system_id, internal_id, external_id, state
            ) VALUES (?, ?, ?, ?, ?, 'MAPPED')
          `).run(
            randomUUID(),
            input.entityId,
            input.systemId,
            input.internalId,
            input.externalId,
          );
        },
      });
    })(),
  };
}

function sqliteAsyncMappingPersistenceEffects(
  database: AsyncEntityPersistenceDatabase,
): AsyncEngineMappingPersistenceEffects {
  return {
    mode: 'async',
    transaction: (operation) => operation({
      loadActiveMappings: async (input) => {
        const rows = (await database.execute<{
          id: string;
          internal_id: string;
          external_id: string;
        }>(`
          SELECT id, internal_id, external_id
          FROM mappings
          WHERE entity_id = ?
            AND system_id = ?
            AND (internal_id = ? OR external_id = ?)
            AND state = 'MAPPED'
        `, [
          input.entityId,
          input.systemId,
          input.internalId,
          input.externalId,
        ])).rows;
        return rows.map((row) => ({
          id: row.id,
          internalId: row.internal_id,
          externalId: row.external_id,
        }));
      },
      loadActiveMappingsForArchival: async (input) => {
        const byCanonicalReference = 'internalId' in input;
        const rows = (await database.execute<{
          id: string;
          internal_id: string;
          external_id: string;
        }>(`
          SELECT id, internal_id, external_id
          FROM mappings
          WHERE entity_id = ?
            AND system_id = ?
            AND ${byCanonicalReference ? 'internal_id' : 'external_id'} = ?
            AND state = 'MAPPED'
        `, [
          input.entityId,
          input.systemId,
          byCanonicalReference ? input.internalId : input.externalId,
        ])).rows;
        return rows.map((row) => ({
          id: row.id,
          internalId: row.internal_id,
          externalId: row.external_id,
        }));
      },
      archiveMappings: async (mappingIds) => {
        for (const mappingId of mappingIds) {
          await database.execute(`
            UPDATE mappings
            SET
              state = 'ARCHIVED',
              updated_at = CURRENT_TIMESTAMP,
              archived_at = CURRENT_TIMESTAMP
            WHERE id = ?
          `, [mappingId]);
        }
      },
      loadInactiveMapping: async (input) => {
        return (await database.execute<{ id: string }>(`
          SELECT id
          FROM mappings
          WHERE entity_id = ?
            AND system_id = ?
            AND internal_id = ?
            AND external_id = ?
            AND state <> 'MAPPED'
          LIMIT 1
        `, [
          input.entityId,
          input.systemId,
          input.internalId,
          input.externalId,
        ])).rows[0];
      },
      reactivateMapping: async (mappingId) => {
        await database.execute(`
          UPDATE mappings
          SET state = 'MAPPED',
              updated_at = CURRENT_TIMESTAMP,
              archived_at = NULL
          WHERE id = ?
        `, [mappingId]);
      },
      insertMapping: async (input) => {
        await database.execute(`
          INSERT INTO mappings (
            id, entity_id, system_id, internal_id, external_id, state
          ) VALUES (?, ?, ?, ?, ?, 'MAPPED')
        `, [
          randomUUID(),
          input.entityId,
          input.systemId,
          input.internalId,
          input.externalId,
        ]);
      },
    }),
  };
}

export class SqliteAsyncAppPersistenceSession
  implements AsyncAppPersistenceSession {
  public readonly dialect = 'sqlite' as const;
  #tail: Promise<void> = Promise.resolve();

  public constructor(
    private readonly persistence: SqliteAsyncSessionPersistence,
  ) {}

  public async execute<
    Row extends Record<string, unknown> = Record<string, unknown>,
  >(
    sql: string,
    parameters: readonly unknown[] = [],
  ): Promise<{ rows: Row[]; affectedRows: number }> {
    return this.executeNow<Row>(sql, parameters);
  }

  private executeNow<
    Row extends Record<string, unknown> = Record<string, unknown>,
  >(
    sql: string,
    parameters: readonly unknown[],
  ): { rows: Row[]; affectedRows: number } {
    const statement = this.persistence.prepare(sql);
    if (/^\s*(?:SELECT|PRAGMA|WITH)\b/iu.test(sql)) {
      return {
        rows: statement.all(...parameters) as Row[],
        affectedRows: 0,
      };
    }
    const result = statement.run(...parameters);
    return {
      rows: [],
      affectedRows: result.changes,
    };
  }

  public async transaction<Result>(
    operation: (
      transaction: AsyncEntityPersistenceDatabase,
    ) => Promise<Result>,
  ): Promise<Result> {
    const active = activeSqliteTransactions.get(this.persistence);
    if (active !== undefined) {
      return operation(active);
    }
    return this.enqueueTransaction(async () => {
      this.persistence.exec('BEGIN IMMEDIATE');
      const transaction: AsyncEntityPersistenceSession = {
        dialect: this.dialect,
        execute: async (sql, parameters = []) =>
          this.executeNow(sql, parameters),
        transaction: (nested) => nested(transaction),
      };
      activeSqliteTransactions.set(this.persistence, transaction);
      try {
        const result = await operation(transaction);
        this.persistence.exec('COMMIT');
        return result;
      } catch (error) {
        this.persistence.exec('ROLLBACK');
        throw error;
      } finally {
        activeSqliteTransactions.delete(this.persistence);
      }
    });
  }

  public async health(): Promise<{
    dialect: 'sqlite';
    healthy: true;
  }> {
    this.persistence.checkHealth();
    return { dialect: 'sqlite', healthy: true };
  }

  public async close(): Promise<void> {
    await this.#tail;
    this.persistence.close();
  }

  private enqueueTransaction<Result>(
    operation: () => Result | Promise<Result>,
  ): Promise<Result> {
    const result = this.#tail.then(operation);
    this.#tail = result.then(() => undefined, () => undefined);
    return result;
  }
}

const activeSqliteTransactions = new WeakMap<
  SqliteAsyncSessionPersistence,
  AsyncEntityPersistenceSession
>();

function claimSqliteWebhookDeduplication(
  persistence: AppPersistence,
  sourceSystem: string,
  sourceId: string,
  expiresBefore: string,
): boolean {
  const internal = persistence as AppPersistence & {
    claimWebhookDeduplication?(
      sourceSystem: string,
      sourceId: string,
      expiresBefore: string,
    ): boolean;
  };
  if (internal.claimWebhookDeduplication !== undefined) {
    return internal.claimWebhookDeduplication(
      sourceSystem,
      sourceId,
      expiresBefore,
    );
  }
  throw new Error('SQLite persistence does not support atomic webhook acceptance');
}


export function asAsyncPersistenceModule<Module extends object>(
  module: Module,
): AsyncPersistenceModule<Module> {
  return new Proxy(Object.create(null) as object, {
    get: (_target, property) => {
      const value = Reflect.get(module, property);
      if (typeof value !== 'function') return value;
      return (...parameters: unknown[]) =>
        asyncPersistenceOperation(() =>
          Reflect.apply(value, module, parameters));
    },
  }) as AsyncPersistenceModule<Module>;
}

export function asyncPersistenceOperation<Result>(
  operation: SqliteAsyncOperation<Result>,
): Promise<Awaited<Result>> {
  return Promise.resolve().then(operation);
}

function createAsyncSqliteEngineRetentionPersistenceEffects(
  effects: SyncEngineRetentionPersistenceEffects,
): AsyncEngineRetentionPersistenceEffects {
  return {
    mode: 'async',
    tar: {
      transaction: (operation) => asyncPersistenceOperation(() =>
        effects.tar.transaction(operation)),
    },
    sync: {
      transaction: (operation) => asyncPersistenceOperation(() =>
        effects.sync.transaction(operation)),
    },
  };
}
