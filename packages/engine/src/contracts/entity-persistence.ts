// SPDX-License-Identifier: Apache-2.0
export interface EntityPersistenceStatement {
  all(...parameters: readonly unknown[]): unknown;
  get(...parameters: readonly unknown[]): unknown;
  run(...parameters: readonly unknown[]): unknown;
}

export interface EntityPersistenceDatabase {
  exec(sql: string): unknown;
  prepare(sql: string): EntityPersistenceStatement;
  transaction<T>(operation: () => T): () => T;
}

export interface AsyncEntityPersistenceDatabase {
  execute<Row extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    parameters?: readonly unknown[],
  ): Promise<{
    rows: Row[];
    affectedRows: number;
  }>;
}

export interface AsyncEntityPersistenceSession
  extends AsyncEntityPersistenceDatabase {
  readonly dialect: 'sqlite' | 'postgres' | 'mysql' | 'mariadb';
  transaction<Result>(
    operation: (
      transaction: AsyncEntityPersistenceDatabase,
    ) => Promise<Result>,
  ): Promise<Result>;
}

export interface AsyncEntityPersistenceMigrationOperations {
  ensureHistoryTable(
    database: AsyncEntityPersistenceDatabase,
  ): Promise<void>;
  historyColumns(
    database: AsyncEntityPersistenceDatabase,
  ): Promise<readonly string[]>;
  addVersionColumn(
    database: AsyncEntityPersistenceDatabase,
  ): Promise<void>;
  appliedByName(
    database: AsyncEntityPersistenceDatabase,
    name: string,
  ): Promise<AppliedMigration | undefined>;
  appliedByVersion(
    database: AsyncEntityPersistenceDatabase,
    version: number,
  ): Promise<{ readonly name: string } | undefined>;
  adoptedEngineVersion(
    database: AsyncEntityPersistenceDatabase,
    version: number,
  ): Promise<{ readonly version: number } | undefined>;
  adoptVersion(
    database: AsyncEntityPersistenceDatabase,
    name: string,
    version: number,
  ): Promise<void>;
  recordMigration(
    database: AsyncEntityPersistenceDatabase,
    name: string,
    version: number | undefined,
  ): Promise<void>;
}

export async function runInAsyncEntityPersistenceTransaction<Result>(
  database: AsyncEntityPersistenceDatabase,
  operation: (
    transaction: AsyncEntityPersistenceDatabase,
  ) => Promise<Result>,
): Promise<Result> {
  const transaction = (
    database as Partial<AsyncEntityPersistenceSession>
  ).transaction;
  if (typeof transaction !== 'function') {
    throw new Error(
      'Async entity persistence database does not support transactions',
    );
  }
  return transaction.call(database, operation);
}

export interface EntityMigration {
  readonly version?: number;
  readonly name: string;
  readonly dependsOn: readonly string[];
  readonly adoptedEngineVersion?: number;
  apply(database: EntityPersistenceDatabase): unknown;
  validate?(database: EntityPersistenceDatabase, registry: unknown): void;
}

export interface AsyncEntityMigration {
  readonly version?: number;
  readonly name: string;
  readonly dependsOn: readonly string[];
  readonly adoptedEngineVersion?: number;
  apply(database: AsyncEntityPersistenceDatabase): unknown | Promise<unknown>;
  validate?(
    database: AsyncEntityPersistenceDatabase,
    registry: unknown,
  ): void | Promise<void>;
}

export interface EntityMigrationInput {
  readonly version?: number;
  readonly name: string;
  readonly dependsOn?: readonly string[];
  readonly adoptedEngineVersion?: number;
  apply(database: EntityPersistenceDatabase): unknown;
  validate?(database: EntityPersistenceDatabase, registry: unknown): void;
}

export interface AsyncEntityMigrationInput {
  readonly version?: number;
  readonly name: string;
  readonly dependsOn?: readonly string[];
  readonly adoptedEngineVersion?: number;
  apply(database: AsyncEntityPersistenceDatabase): unknown | Promise<unknown>;
  validate?(
    database: AsyncEntityPersistenceDatabase,
    registry: unknown,
  ): void | Promise<void>;
}

export interface EntityRepositoryContribution {
  readonly name: string;
  readonly entity: string;
  readonly repository: object;
}

export interface EntityRepository<
  TRecord,
  TProjection,
  TUpdate = TProjection,
> {
  create(database: unknown, projection: TProjection): TRecord;
  load(database: unknown, id: string): TRecord | null;
  update(database: unknown, id: string, projection: TUpdate): void;
  softDelete(database: unknown, id: string): void;
}

export interface AsyncEntityRepository<
  TRecord,
  TProjection,
  TUpdate = TProjection,
> {
  create(
    database: AsyncEntityPersistenceDatabase,
    projection: TProjection,
  ): Promise<TRecord>;
  load(
    database: AsyncEntityPersistenceDatabase,
    id: string,
  ): Promise<TRecord | null>;
  update(
    database: AsyncEntityPersistenceDatabase,
    id: string,
    projection: TUpdate,
  ): Promise<void>;
  softDelete(
    database: AsyncEntityPersistenceDatabase,
    id: string,
  ): Promise<void>;
}

type RepositoryMethod<
  TMethod,
> = TMethod extends (
  database: infer _TDatabase,
  ...parameters: infer TParameters
) => infer TResult
  ? (...parameters: TParameters) => TResult
  : TMethod;

export type BoundEntityRepository<TRepository extends object> = {
  readonly [TKey in keyof TRepository]:
    RepositoryMethod<TRepository[TKey]>;
};

export type BoundAsyncEntityRepository<TRepository extends object> =
  BoundEntityRepository<TRepository>;

export interface EntityDeliveryStateInput {
  readonly operation: string;
  readonly entityId: string;
  readonly internalId: string;
  readonly targetSystem: string;
  readonly externalId: string;
  readonly sourceSystem?: string;
  readonly sourceExternalId?: string;
  readonly projection?: Readonly<Record<string, unknown>>;
}

export interface EntityDeliveryStateRepository {
  persistDeliveryState(
    database: AsyncEntityPersistenceDatabase,
    input: EntityDeliveryStateInput,
  ): Promise<boolean>;
}

export interface EntityMaterializationIntent {
  readonly entityId: string;
  readonly [key: string]: unknown;
}

export interface EntityMaterializationResult {
  readonly internalId: string;
}

export interface EntityMaterializationContext {
  readonly database: AsyncEntityPersistenceDatabase;
  readonly repositories: ReadonlyMap<string, object>;
  readonly repositoriesByEntity: ReadonlyMap<string, object>;
}

export interface EntityMaterializer {
  readonly name: string;
  readonly entity: string;
  readonly entityId: string;
  materialize(
    intent: EntityMaterializationIntent,
    context: EntityMaterializationContext,
  ): EntityMaterializationResult | Promise<EntityMaterializationResult>;
}

export type EntityMaterializerInput = EntityMaterializer;

export interface EntityPersistenceContributionInput {
  readonly migrations?: readonly EntityMigrationInput[];
  readonly repositories?: readonly EntityRepositoryContribution[];
  readonly materializers?: readonly EntityMaterializerInput[];
  readonly mappingSystemIds?: Readonly<Record<string, string>>;
}

export interface EntityPersistenceContribution {
  readonly migrations: readonly EntityMigration[];
  readonly repositories: readonly EntityRepositoryContribution[];
  readonly materializers: readonly EntityMaterializer[];
  readonly mappingSystemIds: Readonly<Record<string, string>>;
}

export interface AsyncEntityPersistenceContribution {
  readonly asynchronous: true;
  readonly migrations: readonly AsyncEntityMigration[];
  readonly repositories: readonly EntityRepositoryContribution[];
  readonly materializers: readonly EntityMaterializer[];
  readonly mappingSystemIds: Readonly<Record<string, string>>;
}

export const emptyEntityPersistenceContribution =
  createEntityPersistenceContribution({});

export const emptyAsyncEntityPersistenceContribution =
  createAsyncEntityPersistenceContribution({});

export function createEntityPersistenceContribution(
  input: EntityPersistenceContributionInput,
): EntityPersistenceContribution {
  const contribution: EntityPersistenceContribution = {
    migrations: (input.migrations ?? []).map((migration) => ({
      ...migration,
      dependsOn: [...(migration.dependsOn ?? [])],
    })),
    repositories: [...(input.repositories ?? [])],
    materializers: [...(input.materializers ?? [])],
    mappingSystemIds: { ...(input.mappingSystemIds ?? {}) },
  };
  validateMigrationDependencies(contribution.migrations);
  validateUniqueNames(contribution.repositories, 'entity repository');
  validateUniqueNames(contribution.materializers, 'entity materializer');
  validateUniqueEntityRegistrations(
    contribution.repositories,
    'entity repository',
  );
  const materializerEntities = new Set<string>();
  for (const materializer of contribution.materializers) {
    if (materializerEntities.has(materializer.entityId)) {
      throw new Error(
        `Duplicate entity materializer for ${materializer.entityId}`,
      );
    }
    materializerEntities.add(materializer.entityId);
  }
  return contribution;
}

export function createAsyncEntityPersistenceContribution(
  input: {
    readonly migrations?: readonly AsyncEntityMigrationInput[];
    readonly repositories?: readonly EntityRepositoryContribution[];
    readonly materializers?: readonly EntityMaterializerInput[];
    readonly mappingSystemIds?: Readonly<Record<string, string>>;
  },
): AsyncEntityPersistenceContribution {
  const contribution: AsyncEntityPersistenceContribution = {
    asynchronous: true,
    migrations: (input.migrations ?? []).map((migration) => ({
      ...migration,
      dependsOn: [...(migration.dependsOn ?? [])],
    })),
    repositories: [...(input.repositories ?? [])],
    materializers: [...(input.materializers ?? [])],
    mappingSystemIds: { ...(input.mappingSystemIds ?? {}) },
  };
  validateMigrationDependencies(contribution.migrations);
  validateUniqueNames(contribution.repositories, 'entity repository');
  validateUniqueNames(contribution.materializers, 'entity materializer');
  validateUniqueEntityRegistrations(
    contribution.repositories,
    'entity repository',
  );
  const materializerEntities = new Set<string>();
  for (const materializer of contribution.materializers) {
    if (materializerEntities.has(materializer.entityId)) {
      throw new Error(
        `Duplicate entity materializer for ${materializer.entityId}`,
      );
    }
    materializerEntities.add(materializer.entityId);
  }
  return contribution;
}

export function mergeEntityPersistenceContributions(
  ...contributions: readonly EntityPersistenceContribution[]
): EntityPersistenceContribution;
export function mergeEntityPersistenceContributions(
  ...contributions: readonly AsyncEntityPersistenceContribution[]
): AsyncEntityPersistenceContribution;
export function mergeEntityPersistenceContributions(
  ...contributions: readonly (
    | EntityPersistenceContribution
    | AsyncEntityPersistenceContribution
  )[]
): EntityPersistenceContribution | AsyncEntityPersistenceContribution {
  const repositories = new Map<string, EntityRepositoryContribution>();
  const materializers = new Map<string, EntityMaterializer>();
  const mappingSystemIds: Record<string, string> = {};
  for (const contribution of contributions) {
    for (const repository of contribution.repositories) {
      repositories.set(repository.entity, repository);
    }
    for (const materializer of contribution.materializers) {
      materializers.set(materializer.entityId, materializer);
    }
    Object.assign(mappingSystemIds, contribution.mappingSystemIds);
  }
  const merged = {
    migrations: contributions.flatMap(({ migrations }) => migrations),
    repositories: [...repositories.values()],
    materializers: [...materializers.values()],
    mappingSystemIds,
  };
  return contributions.every((contribution) =>
    'asynchronous' in contribution && contribution.asynchronous === true
  )
    ? createAsyncEntityPersistenceContribution(
        merged as Parameters<
          typeof createAsyncEntityPersistenceContribution
        >[0],
      )
    : createEntityPersistenceContribution(
        merged as EntityPersistenceContributionInput,
      );
}

type MigrationDefinition = {
  readonly name: string;
  readonly version?: number;
  readonly adoptedEngineVersion?: number;
};

export type AppliedMigration = {
  readonly name: string;
  readonly version: number | null;
};

type EntityMigrationPlan =
  | { readonly action: 'skip' }
  | { readonly action: 'adopt-version'; readonly version: number }
  | { readonly action: 'record'; readonly apply: boolean };

function planEntityMigration(
  migration: MigrationDefinition,
  appliedByName: AppliedMigration | undefined,
  appliedByVersion: { readonly name: string } | undefined,
  adoptedByEngine: boolean,
): EntityMigrationPlan {
  if (appliedByName !== undefined) {
    if (migration.version === undefined) return { action: 'skip' };
    if (
      appliedByName.version !== null
      && appliedByName.version !== migration.version
    ) {
      throw new Error(
        `Migration ${migration.name} is already recorded with version ` +
          `${appliedByName.version}, not ${migration.version}`,
      );
    }
    return appliedByName.version === null
      ? { action: 'adopt-version', version: migration.version }
      : { action: 'skip' };
  }
  if (migration.version !== undefined && appliedByVersion !== undefined) {
    throw new Error(
      `Migration version ${migration.version} is already recorded for ` +
        appliedByVersion.name,
    );
  }
  return { action: 'record', apply: !adoptedByEngine };
}

function migrationValidationTasks<
  Database,
  Migration extends {
    validate?(database: Database, registry: unknown): unknown;
  },
>(
  migrations: readonly Migration[],
  database: Database,
  registry: unknown,
): Array<() => unknown> {
  return migrations.flatMap((migration) =>
    migration.validate === undefined
      ? []
      : [() => migration.validate?.(database, registry)]);
}

export function runEntityPersistenceMigrations(
  database: EntityPersistenceDatabase,
  contribution: EntityPersistenceContribution,
  registry?: unknown,
): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS _entity_schema_version (
      name TEXT PRIMARY KEY,
      version INTEGER UNIQUE,
      applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);
  const versionColumns = database.prepare(
    'PRAGMA table_info(_entity_schema_version)',
  ).all() as Array<{ name: string }>;
  if (!versionColumns.some(({ name }) => name === 'version')) {
    database.exec(
      'ALTER TABLE _entity_schema_version ADD COLUMN version INTEGER',
    );
  }

  for (const migration of contribution.migrations) {
    const appliedByName = database.prepare(`
      SELECT name, version FROM _entity_schema_version WHERE name = ?
    `).get(migration.name) as
      | { name: string; version: number | null }
      | undefined;
    const appliedByVersion = migration.version === undefined
      ? undefined
      : database.prepare(`
        SELECT name FROM _entity_schema_version WHERE version = ?
      `).get(migration.version) as { name: string } | undefined;
    const adopted = migration.adoptedEngineVersion === undefined
      ? undefined
      : database.prepare(`
          SELECT version FROM _schema_version WHERE version = ?
        `).get(migration.adoptedEngineVersion);
    const plan = planEntityMigration(
      migration,
      appliedByName,
      appliedByVersion,
      adopted !== undefined,
    );
    if (plan.action === 'skip') continue;
    if (plan.action === 'adopt-version') {
      database.prepare(`
        UPDATE _entity_schema_version
        SET version = ?
        WHERE name = ? AND version IS NULL
      `).run(plan.version, migration.name);
      continue;
    }
    database.transaction(() => {
      if (plan.apply) {
        migration.apply(database);
      }
      if (migration.version === undefined) {
        database.prepare(`
          INSERT INTO _entity_schema_version (name) VALUES (?)
        `).run(migration.name);
      } else {
        database.prepare(`
          INSERT INTO _entity_schema_version (name, version) VALUES (?, ?)
        `).run(migration.name, migration.version);
      }
    })();
  }

  for (const validate of migrationValidationTasks(
    contribution.migrations,
    database,
    registry,
  )) {
    validate();
  }
}

export async function runAsyncEntityPersistenceMigrations(
  session: AsyncEntityPersistenceSession,
  contribution: AsyncEntityPersistenceContribution,
  registry?: unknown,
  operations: AsyncEntityPersistenceMigrationOperations =
    sqliteAsyncEntityPersistenceMigrationOperations,
): Promise<void> {
  await operations.ensureHistoryTable(session);
  const versionColumns = await operations.historyColumns(session);
  if (!versionColumns.includes('version')) {
    await operations.addVersionColumn(session);
  }

  for (const migration of contribution.migrations) {
    const appliedByName = await operations.appliedByName(
      session,
      migration.name,
    );
    const appliedByVersion = migration.version === undefined
      ? undefined
      : await operations.appliedByVersion(session, migration.version);
    const adopted = migration.adoptedEngineVersion === undefined
      ? undefined
      : await operations.adoptedEngineVersion(
          session,
          migration.adoptedEngineVersion,
        );
    const plan = planEntityMigration(
      migration,
      appliedByName,
      appliedByVersion,
      adopted !== undefined,
    );
    if (plan.action === 'skip') continue;
    if (plan.action === 'adopt-version') {
      await operations.adoptVersion(session, migration.name, plan.version);
      continue;
    }
    await session.transaction(async (transaction) => {
      if (plan.apply) {
        await migration.apply(transaction);
      }
      await operations.recordMigration(
        transaction,
        migration.name,
        migration.version,
      );
    });
  }

  for (const validate of migrationValidationTasks(
    contribution.migrations,
    session,
    registry,
  )) {
    await validate();
  }
}

export function createAsyncEntityPersistenceMigrationOperations(
  dialect: Pick<
    AsyncEntityPersistenceMigrationOperations,
    'ensureHistoryTable' | 'historyColumns'
  >,
): AsyncEntityPersistenceMigrationOperations {
  return {
    ...dialect,
    addVersionColumn: async (database) => {
      await database.execute(
        'ALTER TABLE _entity_schema_version ADD COLUMN version INTEGER',
      );
    },
    appliedByName: async (database, name) =>
      (await database.execute<AppliedMigration>(
        'SELECT name, version FROM _entity_schema_version WHERE name = ?',
        [name],
      )).rows[0],
    appliedByVersion: async (database, version) =>
      (await database.execute<{ name: string }>(
        'SELECT name FROM _entity_schema_version WHERE version = ?',
        [version],
      )).rows[0],
    adoptedEngineVersion: async (database, version) =>
      (await database.execute<{ version: number }>(
        'SELECT version FROM _schema_version WHERE version = ?',
        [version],
      )).rows[0],
    adoptVersion: async (database, name, version) => {
      await database.execute(`
        UPDATE _entity_schema_version
        SET version = ?
        WHERE name = ? AND version IS NULL
      `, [version, name]);
    },
    recordMigration: async (database, name, version) => {
      await database.execute(version === undefined
        ? 'INSERT INTO _entity_schema_version (name) VALUES (?)'
        : `
          INSERT INTO _entity_schema_version (name, version)
          VALUES (?, ?)
        `,
      version === undefined ? [name] : [name, version]);
    },
  };
}

const sqliteAsyncEntityPersistenceMigrationOperations =
  createAsyncEntityPersistenceMigrationOperations({
    ensureHistoryTable: async (database) => {
      await database.execute(`
        CREATE TABLE IF NOT EXISTS _entity_schema_version (
          name TEXT PRIMARY KEY,
          version INTEGER UNIQUE,
          applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
      `);
    },
    historyColumns: async (database) =>
      (await database.execute<{ name: string }>(
        'PRAGMA table_info(_entity_schema_version)',
      )).rows.map(({ name }) => name),
  });

export class EntityPersistenceRegistry {
  private readonly repositories: ReadonlyMap<string, object>;
  private readonly repositoriesByEntity: ReadonlyMap<string, object>;
  private readonly materializers: ReadonlyMap<string, EntityMaterializer>;
  private readonly mappingSystemIds: Readonly<Record<string, string>>;

  public constructor(
    contribution: AsyncEntityPersistenceContribution,
  ) {
    this.repositories = new Map(
      contribution.repositories.map(({ name, repository }) => [
        name,
        repository,
      ]),
    );
    this.materializers = new Map(
      contribution.materializers.map((materializer) => [
        materializer.entityId,
        materializer,
      ]),
    );
    this.repositoriesByEntity = new Map(
      contribution.repositories.map(({ entity, repository }) => [
        entity,
        repository,
      ]),
    );
    this.mappingSystemIds = contribution.mappingSystemIds;
  }

  public materialize(
    database: unknown,
    intent: EntityMaterializationIntent,
  ): Promise<EntityMaterializationResult> {
    const materializer = this.materializers.get(intent.entityId);
    if (materializer === undefined) {
      throw new Error(
        `No entity materializer is registered for ${intent.entityId}`,
      );
    }

    return Promise.resolve(materializer.materialize(intent, {
      database,
      repositories: this.repositories,
      repositoriesByEntity: this.repositoriesByEntity,
    })).then((result) =>
      validateMaterializationResult(materializer.name, result));
  }

  public getRepository<T extends object>(name: string): T {
    const repository = this.repositories.get(name);
    if (repository === undefined) {
      throw new Error(`No entity repository is registered as ${name}`);
    }
    return repository as T;
  }

  public getRepositoryForEntity<T extends object>(entity: string): T {
    const repository = this.repositoriesByEntity.get(entity);
    if (repository === undefined) {
      throw new Error(
        `No entity repository is registered for ${entity}`,
      );
    }
    return repository as T;
  }

  public updateProjection<TProjection>(
    database: unknown,
    entity: string,
    internalId: string,
    projection: TProjection,
  ): void | Promise<void> {
    const repository = this.getRepositoryForEntity<EntityRepository<
      unknown,
      unknown,
      TProjection
    >>(entity);
    return repository.update(database, internalId, projection);
  }

  public persistDeliveryState(
    database: unknown,
    input: EntityDeliveryStateInput,
  ): boolean | Promise<boolean> {
    const materializer = this.materializers.get(input.entityId);
    if (materializer === undefined) return false;
    const repository = this.repositoriesByEntity.get(materializer.entity);
    const persist = (
      repository as Partial<EntityDeliveryStateRepository> | undefined
    )?.persistDeliveryState;
    return persist?.call(repository, database, input) ?? false;
  }

  public mappingSystemId(system: string): string {
    return this.mappingSystemIds[system] ?? system;
  }

  public bind(database: unknown): BoundEntityPersistenceRegistry {
    return new BoundEntityPersistenceRegistry(
      database,
      this.repositories,
      this.repositoriesByEntity,
      this.materializers,
      this.mappingSystemIds,
    );
  }
}

export class BoundEntityPersistenceRegistry {
  readonly #database: unknown;
  readonly #repositories: ReadonlyMap<string, object>;
  readonly #repositoriesByEntity: ReadonlyMap<string, object>;
  readonly #rawRepositories: ReadonlyMap<string, object>;
  readonly #rawRepositoriesByEntity: ReadonlyMap<string, object>;
  readonly #materializers: ReadonlyMap<string, EntityMaterializer>;
  readonly #mappingSystemIds: Readonly<Record<string, string>>;

  public constructor(
    database: unknown,
    repositories: ReadonlyMap<string, object>,
    repositoriesByEntity: ReadonlyMap<string, object>,
    materializers: ReadonlyMap<string, EntityMaterializer>,
    mappingSystemIds: Readonly<Record<string, string>>,
  ) {
    this.#database = database;
    this.#rawRepositories = repositories;
    this.#rawRepositoriesByEntity = repositoriesByEntity;
    this.#materializers = materializers;
    this.#mappingSystemIds = mappingSystemIds;
    this.#repositories = new Map(
      [...repositories].map(([name, repository]) => [
        name,
        bindRepository(database, repository),
      ]),
    );
    this.#repositoriesByEntity = new Map(
      [...repositoriesByEntity].map(([entity, repository]) => [
        entity,
        bindRepository(database, repository),
      ]),
    );
  }

  public materialize(
    intent: EntityMaterializationIntent,
  ): Promise<EntityMaterializationResult> {
    const materializer = this.#materializers.get(intent.entityId);
    if (materializer === undefined) {
      throw new Error(
        `No entity materializer is registered for ${intent.entityId}`,
      );
    }
    return Promise.resolve(materializer.materialize(intent, {
      database: this.#database,
      repositories: this.#rawRepositories,
      repositoriesByEntity: this.#rawRepositoriesByEntity,
    })).then((result) =>
      validateMaterializationResult(materializer.name, result));
  }

  public getRepository<TRepository extends object>(
    name: string,
  ): BoundEntityRepository<TRepository> {
    const repository = this.#repositories.get(name);
    if (repository === undefined) {
      throw new Error(`No entity repository is registered as ${name}`);
    }
    return repository as BoundEntityRepository<TRepository>;
  }

  public getRepositoryForEntity<TRepository extends object>(
    entity: string,
  ): BoundEntityRepository<TRepository> {
    const repository = this.#repositoriesByEntity.get(entity);
    if (repository === undefined) {
      throw new Error(
        `No entity repository is registered for ${entity}`,
      );
    }
    return repository as BoundEntityRepository<TRepository>;
  }

  public updateProjection<TProjection>(
    entity: string,
    internalId: string,
    projection: TProjection,
  ): void | Promise<void> {
    return this.getRepositoryForEntity<EntityRepository<
      unknown,
      unknown,
      TProjection
    >>(entity).update(internalId, projection);
  }

  public persistDeliveryState(
    input: EntityDeliveryStateInput,
  ): boolean | Promise<boolean> {
    const materializer = this.#materializers.get(input.entityId);
    if (materializer === undefined) return false;
    const repository = this.#repositoriesByEntity.get(materializer.entity);
    const persist = (
      repository as Partial<
        BoundEntityRepository<EntityDeliveryStateRepository>
      > | undefined
    )?.persistDeliveryState;
    return persist?.call(repository, input) ?? false;
  }

  public mappingSystemId(system: string): string {
    return this.#mappingSystemIds[system] ?? system;
  }
}

function bindRepository(database: unknown, repository: object): object {
  const bound: Record<PropertyKey, unknown> = {};
  for (const key of Reflect.ownKeys(repository)) {
    const value = Reflect.get(repository, key);
    Object.defineProperty(bound, key, {
      configurable: false,
      enumerable: true,
      writable: false,
      value: typeof value === 'function'
        ? (...parameters: unknown[]) =>
            Reflect.apply(value, repository, [database, ...parameters])
        : value,
    });
  }

  return Object.freeze(bound);
}

function validateMaterializationResult(
  materializerName: string,
  result: EntityMaterializationResult,
): EntityMaterializationResult {
  if (
    typeof result.internalId !== 'string' ||
    result.internalId.trim().length === 0
  ) {
    throw new Error(
      `Entity materializer ${materializerName} must return an internalId`,
    );
  }
  return result;
}

function validateMigrationDependencies(
  migrations: readonly {
    readonly name: string;
    readonly version?: number;
    readonly dependsOn: readonly string[];
  }[],
): void {
  validateUniqueNames(migrations, 'migration');
  const versions = new Set<number>();
  const registered = new Set(migrations.map(({ name }) => name));
  const declared = new Set<string>();
  for (const migration of migrations) {
    if (migration.version !== undefined) {
      if (!Number.isInteger(migration.version) || migration.version < 1) {
        throw new Error(
          `Migration ${migration.name} has invalid version ${migration.version}`,
        );
      }
      if (versions.has(migration.version)) {
        throw new Error(`Duplicate migration version ${migration.version}`);
      }
      versions.add(migration.version);
    }
    for (const dependency of migration.dependsOn) {
      if (!registered.has(dependency)) {
        throw new Error(
          `Migration ${migration.name} references unknown dependency ${dependency}`,
        );
      }
      if (!declared.has(dependency)) {
        throw new Error(
          `Migration ${migration.name} references dependency ${dependency} before it is declared`,
        );
      }
    }
    declared.add(migration.name);
  }
}

function validateUniqueNames(
  contributions: readonly { readonly name: string }[],
  kind: string,
): void {
  const names = new Set<string>();
  for (const contribution of contributions) {
    if (names.has(contribution.name)) {
      throw new Error(`Duplicate ${kind} name ${contribution.name}`);
    }
    names.add(contribution.name);
  }
}

function validateUniqueEntityRegistrations(
  contributions: readonly {
    readonly name: string;
    readonly entity: string;
  }[],
  kind: string,
): void {
  const entities = new Set<string>();
  for (const contribution of contributions) {
    if (entities.has(contribution.entity)) {
      throw new Error(
        `Duplicate ${kind} for entity ${contribution.entity}`,
      );
    }
    entities.add(contribution.entity);
  }
}
