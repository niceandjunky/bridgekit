// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';
import type {
  ContractRegistry,
} from '../../src/contracts/contract-registry.js';
import {
  createEntityPersistenceContribution,
  type AsyncEntityPersistenceDatabase,
  type EntityDeliveryStateInput,
  type EntityMaterializationContext,
  type EntityMaterializationIntent,
  type EntityPersistenceDatabase,
  type EntityRepository,
} from '../../src/contracts/entity-persistence.js';

export interface IdentityProjection {
  readonly firstName?: string | null;
  readonly lastName?: string | null;
  readonly email?: string | null;
}

export interface CanonicalIdentity extends Required<IdentityProjection> {
  readonly id: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly deletedAt: string | null;
}

export interface ProfileProjection {
  readonly recordKey?: string | null;
  readonly identityId: string;
  readonly managerProfileId?: string | null;
}

export interface CanonicalProfile {
  readonly id: string;
  readonly recordKey: string | null;
  readonly identityId: string;
  readonly managerProfileId: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly deletedAt: string | null;
}

interface IdentityRow {
  id: string;
  first_name: string | null;
  last_name: string | null;
  email: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

interface ProfileRow {
  id: string;
  profile_id: string | null;
  identity_id: string;
  manager_profile_id: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

const identityRepository: EntityRepository<
  CanonicalIdentity,
  IdentityProjection
> = {
  create(database, projection) {
    const sqlite = fixtureDatabase(database);
    const id = randomUUID();
    sqlite.prepare(`
      INSERT INTO identities (id, first_name, last_name, email)
      VALUES (?, ?, ?, ?)
    `).run(
      id,
      projection.firstName ?? null,
      projection.lastName ?? null,
      projection.email ?? null,
    );
    const record = identityRepository.load(database, id);
    if (record === null) throw new Error(`Created Identity ${id} could not be loaded`);
    return record;
  },
  load(database, id) {
    const row = fixtureDatabase(database).prepare(`
      SELECT
        id, first_name, last_name, email,
        created_at, updated_at, deleted_at
      FROM identities
      WHERE id = ?
    `).get(id) as IdentityRow | undefined;
    return row === undefined ? null : {
      id: row.id,
      firstName: row.first_name,
      lastName: row.last_name,
      email: row.email,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      deletedAt: row.deleted_at,
    };
  },
  update(database, id, projection) {
    const updated = fixtureDatabase(database).prepare(`
      UPDATE identities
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
    ) as { changes: number };
    if (updated.changes === 0) {
      throw new Error(`Active Identity ${id} was not found`);
    }
  },
  softDelete(database, id) {
    const sqlite = fixtureDatabase(database);
    sqlite.transaction(() => {
      const referenced = sqlite.prepare(`
        SELECT 1
        WHERE EXISTS (
          SELECT 1 FROM profiles
          WHERE identity_id = ? AND deleted_at IS NULL
        ) OR EXISTS (
          SELECT 1 FROM mappings
          WHERE entity_id = 'entity-identity'
            AND internal_id = ? AND state = 'MAPPED'
        )
        LIMIT 1
      `).get(id, id);
      if (referenced !== undefined) {
        throw identityConstraintViolation(
          `Identity ${id} still has an active role or System Mapping`,
        );
      }
      const deleted = sqlite.prepare(`
        UPDATE identities
        SET deleted_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
        WHERE id = ? AND deleted_at IS NULL
      `).run(id) as { changes: number };
      if (deleted.changes === 0) {
        throw new Error(`Active Identity ${id} was not found`);
      }
    })();
  },
};

const profileRepository: EntityRepository<
  CanonicalProfile,
  ProfileProjection,
  Partial<ProfileProjection>
> & {
  persistDeliveryState(
    database: unknown,
    input: EntityDeliveryStateInput,
  ): boolean;
} = {
  create(database, projection) {
    const sqlite = fixtureDatabase(database);
    assertActiveIdentity(sqlite, projection.identityId);
    if (
      projection.managerProfileId !== undefined &&
      projection.managerProfileId !== null
    ) {
      assertActiveProfile(sqlite, projection.managerProfileId);
    }
    const id = randomUUID();
    sqlite.prepare(`
      INSERT INTO profiles (
        id, profile_id, identity_id, manager_profile_id
      ) VALUES (?, ?, ?, ?)
    `).run(
      id,
      normaliseProfileId(projection.recordKey),
      projection.identityId,
      projection.managerProfileId ?? null,
    );
    const record = profileRepository.load(database, id);
    if (record === null) {
      throw new Error(`Created Profile ${id} could not be loaded`);
    }
    return record;
  },
  load(database, id) {
    const row = fixtureDatabase(database).prepare(`
      SELECT
        id, profile_id, identity_id, manager_profile_id,
        created_at, updated_at, deleted_at
      FROM profiles
      WHERE id = ?
    `).get(id) as ProfileRow | undefined;
    return row === undefined ? null : {
      id: row.id,
      recordKey: row.profile_id,
      identityId: row.identity_id,
      managerProfileId: row.manager_profile_id,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      deletedAt: row.deleted_at,
    };
  },
  update(database, id, projection) {
    const sqlite = fixtureDatabase(database);
    if (projection.identityId !== undefined) {
      assertActiveIdentity(sqlite, projection.identityId);
    }
    if (
      projection.managerProfileId !== undefined &&
      projection.managerProfileId !== null
    ) {
      assertActiveProfile(sqlite, projection.managerProfileId);
    }
    const updated = sqlite.prepare(`
      UPDATE profiles
      SET
        profile_id = CASE WHEN ? = 1 THEN ? ELSE profile_id END,
        identity_id = CASE WHEN ? = 1 THEN ? ELSE identity_id END,
        manager_profile_id = CASE WHEN ? = 1 THEN ?
          ELSE manager_profile_id END,
        updated_at = CURRENT_TIMESTAMP
      WHERE id = ? AND deleted_at IS NULL
    `).run(
      'recordKey' in projection ? 1 : 0,
      normaliseProfileId(projection.recordKey),
      'identityId' in projection ? 1 : 0,
      projection.identityId ?? null,
      'managerProfileId' in projection ? 1 : 0,
      projection.managerProfileId ?? null,
      id,
    ) as { changes: number };
    if (updated.changes === 0) {
      throw new Error(`Active Profile ${id} was not found`);
    }
  },
  softDelete(database, id) {
    const sqlite = fixtureDatabase(database);
    sqlite.transaction(() => {
      const referenced = sqlite.prepare(`
        SELECT 1
        WHERE EXISTS (
          SELECT 1 FROM profiles
          WHERE manager_profile_id = ? AND deleted_at IS NULL
        ) OR EXISTS (
          SELECT 1 FROM mappings
          WHERE entity_id = 'entity-profile'
            AND internal_id = ? AND state = 'MAPPED'
        )
        LIMIT 1
      `).get(id, id);
      if (referenced !== undefined) {
        throw identityConstraintViolation(
          `Profile ${id} still has an active role or System Mapping`,
        );
      }
      const deleted = sqlite.prepare(`
        UPDATE profiles
        SET deleted_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
        WHERE id = ? AND deleted_at IS NULL
      `).run(id) as { changes: number };
      if (deleted.changes === 0) {
        throw new Error(`Active Profile ${id} was not found`);
      }
    })();
  },
  persistDeliveryState(database, input) {
    if (input.operation !== 'destination.deactivateProfile') return false;
    if (
      input.sourceSystem === undefined ||
      input.sourceExternalId === undefined
    ) {
      throw new Error(
        'APP_CLIENT: Deactivation requires source mapping identity',
      );
    }
    finalizeProfileAbsence(fixtureDatabase(database), {
      internalId: input.internalId,
      sourceExternalId: input.sourceExternalId,
      targetExternalId: input.externalId,
    });
    return true;
  },
};

export const fixtureEntityPersistence =
  createEntityPersistenceContribution({
    repositories: [
      {
        name: 'IdentityRepository',
        entity: 'Identity',
        repository: identityRepository,
      },
      {
        name: 'ProfileRepository',
        entity: 'Profile',
        repository: profileRepository,
      },
    ],
    mappingSystemIds: {
      origin: 'system-origin',
      destination: 'system-destination',
    },
    migrations: [
      {
        name: 'canonical-identity-profile',
        adoptedEngineVersion: 14,
        apply: materialiseIdentityTables,
        validate: (database, registry) => {
          validateIdentitySchema(
            database,
            registry as ContractRegistry,
          );
        },
      },
      {
        name: 'canonical-profile-id',
        dependsOn: ['canonical-identity-profile'],
        apply: addProfileId,
      },
      {
        name: 'canonical-identity-profile-system-registry',
        dependsOn: ['canonical-identity-profile'],
        apply: seedFixtureRegistry,
      },
      {
        name: 'canonical-profile-desired-projections',
        dependsOn: [
          'canonical-identity-profile',
          'canonical-profile-id',
        ],
        apply: createDesiredProjections,
      },
      {
        name: 'canonical-profile-delivered-projections',
        dependsOn: ['canonical-profile-desired-projections'],
        apply: addDeliveredProjections,
      },
    ],
    materializers: [
      {
        name: 'FixtureProfileMaterializer',
        entity: 'Profile',
        entityId: 'entity-profile',
        materialize: materializeProfile,
      },
    ],
  });

export function updateCanonicalProfileProjection(
  database: EntityPersistenceDatabase,
  internalId: string,
  projection: Readonly<Record<string, unknown>>,
): void {
  const profile = profileRepository.load(database, internalId);
  if (profile === null) {
    throw new Error(`Active Profile ${internalId} was not found`);
  }
  identityRepository.update(database, profile.identityId, {
    ...(typeof projection.firstName === 'string'
      ? { firstName: projection.firstName }
      : {}),
    ...(typeof projection.lastName === 'string'
      ? { lastName: projection.lastName }
      : {}),
    ...(typeof projection.email === 'string'
      ? { email: projection.email }
      : {}),
  });
  profileRepository.update(database, internalId, {
    ...(typeof projection.recordKey === 'string'
      ? { recordKey: projection.recordKey }
      : {}),
  });
}

function materialiseIdentityTables(
  database: EntityPersistenceDatabase,
): void {
  rebuildMappings(database);
  database.exec(`
    CREATE TABLE IF NOT EXISTS identities (
      id TEXT PRIMARY KEY,
      first_name TEXT,
      last_name TEXT,
      email TEXT,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      deleted_at TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS profiles (
      id TEXT PRIMARY KEY,
      profile_id TEXT,
      identity_id TEXT NOT NULL,
      manager_profile_id TEXT,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      deleted_at TIMESTAMP,
      FOREIGN KEY (identity_id) REFERENCES identities(id),
      FOREIGN KEY (manager_profile_id) REFERENCES profiles(id)
    );
    CREATE INDEX IF NOT EXISTS idx_identities_email
      ON identities(email) WHERE deleted_at IS NULL;
    CREATE INDEX IF NOT EXISTS idx_profiles_identity
      ON profiles(identity_id) WHERE deleted_at IS NULL;
    CREATE INDEX IF NOT EXISTS idx_profiles_manager
      ON profiles(manager_profile_id) WHERE deleted_at IS NULL;
  `);
}

function addProfileId(database: EntityPersistenceDatabase): void {
  const columns = database.prepare('PRAGMA table_info(profiles)').all() as
    Array<{ name: string }>;
  if (columns.some(({ name }) => name === 'profile_id')) return;
  database.exec(`
    ALTER TABLE profiles RENAME TO profiles_before_profile_id;
    CREATE TABLE profiles (
      id TEXT PRIMARY KEY,
      profile_id TEXT,
      identity_id TEXT NOT NULL,
      manager_profile_id TEXT,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      deleted_at TIMESTAMP,
      FOREIGN KEY (identity_id) REFERENCES identities(id),
      FOREIGN KEY (manager_profile_id) REFERENCES profiles(id)
    );
    INSERT INTO profiles (
      id, identity_id, manager_profile_id, created_at, updated_at, deleted_at
    )
    SELECT
      id, identity_id, manager_profile_id, created_at, updated_at, deleted_at
    FROM profiles_before_profile_id;
    DROP TABLE profiles_before_profile_id;
  `);
}

function seedFixtureRegistry(database: EntityPersistenceDatabase): void {
  database.exec(`
    INSERT INTO systems (id, name, type, enabled)
    VALUES ('system-origin', 'Fixture Source', 'postgres', 1)
    ON CONFLICT(id) DO NOTHING;
    INSERT INTO systems (id, name, type, enabled)
    VALUES ('system-destination', 'Fixture Target', 'mysql', 1)
    ON CONFLICT(id) DO NOTHING;
    INSERT INTO entities (id, name, zod_schema)
    VALUES ('entity-identity', 'Identity', '{}')
    ON CONFLICT(id) DO NOTHING;
    INSERT INTO entities (id, name, zod_schema)
    VALUES ('entity-profile', 'Profile', '{}')
    ON CONFLICT(id) DO NOTHING;

    UPDATE results
    SET
      status = 'RETRY_PENDING',
      message = 'MAPPING_PERSISTENCE: retry pending after APP registry repair'
    WHERE EXISTS (
      SELECT 1
      FROM actions
      WHERE actions.transaction_id = results.transaction_id
        AND actions.action_index = results.action_index
        AND actions.status = 'FAILED'
        AND actions.delivery_phase = 'MAPPING_PERSISTENCE'
        AND actions.delivery_completed_at IS NOT NULL
        AND actions.delivery_external_id IS NOT NULL
        AND EXISTS (
          SELECT 1
          FROM action_delivery_attempts
          WHERE action_delivery_attempts.action_id = actions.id
            AND action_delivery_attempts.phase = 'MAPPING_PERSISTENCE'
            AND action_delivery_attempts.status = 'FAILED'
            AND action_delivery_attempts.message LIKE '%FOREIGN KEY constraint failed%'
        )
    );

    UPDATE actions
    SET
      status = 'PENDING',
      delivery_error = NULL,
      updated_at = CURRENT_TIMESTAMP
    WHERE status = 'FAILED'
      AND delivery_phase = 'MAPPING_PERSISTENCE'
      AND delivery_completed_at IS NOT NULL
      AND delivery_external_id IS NOT NULL
      AND EXISTS (
        SELECT 1
        FROM action_delivery_attempts
        WHERE action_delivery_attempts.action_id = actions.id
          AND action_delivery_attempts.phase = 'MAPPING_PERSISTENCE'
          AND action_delivery_attempts.status = 'FAILED'
          AND action_delivery_attempts.message LIKE '%FOREIGN KEY constraint failed%'
      );
  `);
}

function rebuildMappings(database: EntityPersistenceDatabase): void {
  const columns = new Set(
    (database.prepare('PRAGMA table_info(mappings)').all() as
      Array<{ name: string }>).map(({ name }) => name),
  );
  const fallback = (column: string, value: string): string =>
    columns.has(column) ? column : value;
  const createdAt = fallback('created_at', 'CURRENT_TIMESTAMP');
  const updatedAt = fallback('updated_at', createdAt);
  const archivedAt = fallback('archived_at', 'NULL');
  const needsRegistry = !columns.has('entity_id') || !columns.has('system_id');
  if (needsRegistry) {
    database.exec(`
      CREATE TABLE IF NOT EXISTS systems (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL UNIQUE,
        type TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        CHECK (enabled IN (0, 1))
      );
      CREATE TABLE IF NOT EXISTS entities (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL UNIQUE,
        zod_schema JSON NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
      INSERT INTO entities (id, name, zod_schema)
      VALUES ('entity-profile', 'Profile', '{}')
      ON CONFLICT(id) DO NOTHING;
      INSERT INTO systems (id, name, type)
      VALUES ('system-destination', 'Fixture Target', 'legacy')
      ON CONFLICT(id) DO NOTHING;
    `);
  }
  database.exec(`
    ALTER TABLE mappings RENAME TO mappings_before_fixture_migration;
    CREATE TABLE mappings (
      id TEXT PRIMARY KEY,
      entity_id TEXT NOT NULL,
      system_id TEXT NOT NULL,
      internal_id TEXT NOT NULL,
      external_id TEXT NOT NULL,
      identifier TEXT,
      state TEXT NOT NULL DEFAULT 'UNMAPPED',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      archived_at TIMESTAMP,
      CHECK (
        state IN (
          'UNMAPPED',
          'PENDING_MANUAL_REVIEW',
          'MAPPED',
          'ARCHIVED'
        )
      ),
      FOREIGN KEY (entity_id) REFERENCES entities(id),
      FOREIGN KEY (system_id) REFERENCES systems(id)
    );
    INSERT INTO mappings (
      id, entity_id, system_id, internal_id, external_id, identifier,
      state, created_at, updated_at, archived_at
    )
    SELECT
      id,
      ${fallback('entity_id', "'entity-profile'")},
      ${fallback('system_id', "'system-destination'")},
      internal_id,
      external_id,
      ${fallback('identifier', 'NULL')},
      ${fallback('state', "'MAPPED'")},
      ${createdAt},
      ${updatedAt},
      CASE
        WHEN ${fallback('state', "'MAPPED'")} = 'ARCHIVED'
          THEN COALESCE(${archivedAt}, ${updatedAt}, ${createdAt})
      END
    FROM mappings_before_fixture_migration;
    DROP TABLE mappings_before_fixture_migration;
    CREATE INDEX idx_mappings_entity ON mappings(entity_id);
    CREATE INDEX idx_mappings_system ON mappings(system_id);
    CREATE INDEX idx_mappings_lookup
      ON mappings(entity_id, system_id, external_id);
    CREATE UNIQUE INDEX idx_mappings_one_mapped_external_record
      ON mappings(entity_id, system_id, external_id)
      WHERE state = 'MAPPED';
    CREATE UNIQUE INDEX idx_mappings_one_mapped_per_canonical
      ON mappings(entity_id, system_id, internal_id)
      WHERE state = 'MAPPED';
  `);
}

function createDesiredProjections(
  database: EntityPersistenceDatabase,
): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS desired_projections (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      entity_id TEXT NOT NULL,
      internal_id TEXT NOT NULL,
      source_system_id TEXT NOT NULL,
      source_external_id TEXT NOT NULL,
      target_system_id TEXT NOT NULL,
      projection JSON NOT NULL,
      source_present INTEGER NOT NULL,
      polling_run_id TEXT NOT NULL,
      delivered_projection JSON,
      delivered_at TIMESTAMP,
      source_version_kind TEXT,
      source_version TEXT,
      desire_generation INTEGER NOT NULL DEFAULT 1,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      CHECK (source_present IN (0, 1)),
      UNIQUE (
        entity_id, source_system_id, target_system_id, internal_id
      ),
      UNIQUE (
        entity_id, source_system_id, target_system_id, source_external_id
      ),
      FOREIGN KEY (source_system_id) REFERENCES systems(id),
      FOREIGN KEY (target_system_id) REFERENCES systems(id),
      FOREIGN KEY (entity_id) REFERENCES entities(id),
      FOREIGN KEY (polling_run_id) REFERENCES polling_runs(id)
    );
  `);
}

function addDeliveredProjections(
  database: EntityPersistenceDatabase,
): void {
  const columns = database.prepare(
    'PRAGMA table_info(desired_projections)',
  ).all() as Array<{ name: string }>;
  if (!columns.some(({ name }) => name === 'delivered_projection')) {
    database.exec(`
      ALTER TABLE desired_projections
      ADD COLUMN delivered_projection JSON
    `);
  }
  if (!columns.some(({ name }) => name === 'delivered_at')) {
    database.exec(`
      ALTER TABLE desired_projections
      ADD COLUMN delivered_at TIMESTAMP
    `);
  }
}

function validateIdentitySchema(
  database: EntityPersistenceDatabase,
  registry: ContractRegistry,
): void {
  validateTable(
    database,
    registry.getCanonicalEntity('Identity').tableName,
    ['id', 'first_name', 'last_name', 'email', 'created_at', 'updated_at', 'deleted_at'],
    [],
  );
  validateTable(
    database,
    registry.getCanonicalEntity('Profile').tableName,
    [
      'id',
      'profile_id',
      'identity_id',
      'manager_profile_id',
      'created_at',
      'updated_at',
      'deleted_at',
    ],
    [
      { from: 'identity_id', table: 'identities' },
      { from: 'manager_profile_id', table: 'profiles' },
    ],
  );
}

function validateTable(
  database: EntityPersistenceDatabase,
  table: string,
  expectedColumns: readonly string[],
  expectedForeignKeys: readonly { from: string; table: string }[],
): void {
  const columns = database.prepare(`PRAGMA table_info(${table})`).all() as
    Array<{ name: string; pk: number; notnull: number }>;
  if (
    columns.length !== expectedColumns.length ||
    columns.some(({ name }, index) => name !== expectedColumns[index])
  ) {
    throw new Error(
      `APP schema drift for ${table}: expected columns ` +
        expectedColumns.join(', '),
    );
  }
  if (columns.find(({ name }) => name === 'id')?.pk !== 1) {
    throw new Error(`APP schema drift for ${table}: id must be a primary key`);
  }
  for (const required of ['created_at', 'updated_at']) {
    if (
      columns.find(({ name }) => name === required)?.notnull !== 1
    ) {
      throw new Error(
        `APP schema drift for ${table}: ${required} must be NOT NULL`,
      );
    }
  }
  const foreignKeys = database.prepare(
    `PRAGMA foreign_key_list(${table})`,
  ).all() as Array<{ from: string; table: string; to: string }>;
  for (const expected of expectedForeignKeys) {
    if (!foreignKeys.some((actual) =>
      actual.from === expected.from &&
      actual.table === expected.table &&
      actual.to === 'id'
    )) {
      throw new Error(
        `APP schema drift for ${table}: missing foreign key ${expected.from}`,
      );
    }
  }
}

function materializeProfile(
  intent: EntityMaterializationIntent,
  context: EntityMaterializationContext,
): { internalId: string } | Promise<{ internalId: string }> {
  const identity = context.repositoriesByEntity.get('Identity') as
    | typeof identityRepository
    | undefined;
  const profile = context.repositoriesByEntity.get('Profile') as
    | typeof profileRepository
    | undefined;
  if (identity === undefined || profile === undefined) {
    throw new Error(
      'Identity and Profile repositories are required for materialization',
    );
  }
  if (!isIdentityProjection(intent.identity)) {
    throw new Error('Profile materialization requires a Identity projection');
  }
  if (
    typeof context.database === 'object' &&
    context.database !== null &&
    'execute' in context.database &&
    typeof context.database.execute === 'function'
  ) {
    const database = context.database as AsyncEntityPersistenceDatabase;
    return materializeProfileAsync(database, intent);
  }
  const database = fixtureDatabase(context.database);
  seedFixtureRegistry(database);
  const createdIdentity = identity.create(database, intent.identity);
  const createdProfile = profile.create(database, {
    recordKey: typeof intent.recordKey === 'string'
      ? intent.recordKey
      : undefined,
    identityId: createdIdentity.id,
    managerProfileId: typeof intent.managerProfileId === 'string'
      ? intent.managerProfileId
      : undefined,
  });
  return { internalId: createdProfile.id };
}

async function materializeProfileAsync(
  database: AsyncEntityPersistenceDatabase,
  intent: EntityMaterializationIntent & {
    identity: IdentityProjection;
  },
): Promise<{ internalId: string }> {
  await database.execute(`
    INSERT OR IGNORE INTO systems (id, name, type, enabled)
    VALUES
      ('system-origin', 'Origin', 'api', 1),
      ('system-destination', 'Destination', 'api', 1)
  `);
  await database.execute(`
    INSERT OR IGNORE INTO entities (id, name, zod_schema)
    VALUES ('entity-profile', 'Profile', '{}')
  `);
  const identityId = randomUUID();
  await database.execute(`
    INSERT INTO identities (id, first_name, last_name, email)
    VALUES (?, ?, ?, ?)
  `, [
    identityId,
    intent.identity.firstName ?? null,
    intent.identity.lastName ?? null,
    intent.identity.email ?? null,
  ]);
  const internalId = randomUUID();
  await database.execute(`
    INSERT INTO profiles (
      id, profile_id, identity_id, manager_profile_id
    ) VALUES (?, ?, ?, ?)
  `, [
    internalId,
    typeof intent.recordKey === 'string'
      ? normaliseProfileId(intent.recordKey)
      : null,
    identityId,
    typeof intent.managerProfileId === 'string'
      ? intent.managerProfileId
      : null,
  ]);
  return { internalId };
}

function finalizeProfileAbsence(
  database: EntityPersistenceDatabase,
  input: {
    internalId: string;
    sourceExternalId: string;
    targetExternalId: string;
  },
): void {
  database.transaction(() => {
    const desired = database.prepare(`
      SELECT 1
      FROM desired_projections
      WHERE entity_id = 'entity-profile'
        AND internal_id = ?
        AND source_system_id = 'system-origin'
        AND source_external_id = ?
        AND target_system_id = 'system-destination'
        AND source_present = 0
    `).get(input.internalId, input.sourceExternalId);
    if (desired === undefined) {
      throw new Error(
        `Profile ${input.internalId} is not in a delivered-absence state`,
      );
    }
    const archive = database.prepare(`
      UPDATE mappings
      SET state = 'ARCHIVED',
          archived_at = COALESCE(archived_at, CURRENT_TIMESTAMP),
          updated_at = CURRENT_TIMESTAMP
      WHERE entity_id = 'entity-profile'
        AND internal_id = ?
        AND system_id = ?
        AND external_id = ?
        AND state = 'MAPPED'
    `);
    archive.run(input.internalId, 'system-origin', input.sourceExternalId);
    archive.run(
      input.internalId,
      'system-destination',
      input.targetExternalId,
    );
    database.prepare(`
      UPDATE desired_projections
      SET delivered_projection = NULL,
          delivered_at = CURRENT_TIMESTAMP,
          updated_at = CURRENT_TIMESTAMP
      WHERE entity_id = 'entity-profile'
        AND internal_id = ?
        AND source_system_id = 'system-origin'
        AND source_external_id = ?
        AND target_system_id = 'system-destination'
        AND source_present = 0
    `).run(input.internalId, input.sourceExternalId);
    const remaining = database.prepare(`
      SELECT 1
      FROM mappings
      WHERE entity_id = 'entity-profile'
        AND internal_id = ?
        AND state = 'MAPPED'
      UNION ALL
      SELECT 1
      FROM profiles
      WHERE manager_profile_id = ? AND deleted_at IS NULL
      LIMIT 1
    `).get(input.internalId, input.internalId);
    if (remaining !== undefined) return;
    const profile = database.prepare(`
      SELECT identity_id
      FROM profiles
      WHERE id = ? AND deleted_at IS NULL
    `).get(input.internalId) as { identity_id: string } | undefined;
    if (profile === undefined) return;
    database.prepare(`
      UPDATE profiles
      SET deleted_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
      WHERE id = ? AND deleted_at IS NULL
    `).run(input.internalId);
    database.prepare(`
      UPDATE identities
      SET deleted_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
        AND deleted_at IS NULL
        AND NOT EXISTS (
          SELECT 1
          FROM profiles
          WHERE identity_id = identities.id AND deleted_at IS NULL
        )
    `).run(profile.identity_id);
  })();
}

function assertActiveIdentity(
  database: EntityPersistenceDatabase,
  id: string,
): void {
  if (database.prepare(`
    SELECT 1 FROM identities WHERE id = ? AND deleted_at IS NULL
  `).get(id) === undefined) {
    throw identityConstraintViolation(`Active Identity ${id} was not found`);
  }
}

function assertActiveProfile(
  database: EntityPersistenceDatabase,
  id: string,
): void {
  if (database.prepare(`
    SELECT 1 FROM profiles WHERE id = ? AND deleted_at IS NULL
  `).get(id) === undefined) {
    throw identityConstraintViolation(`Active Profile ${id} was not found`);
  }
}

function isIdentityProjection(value: unknown): value is IdentityProjection {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const projection = value as Record<string, unknown>;
  return ['firstName', 'lastName', 'email'].every((field) =>
    projection[field] === undefined ||
    projection[field] === null ||
    typeof projection[field] === 'string',
  );
}

function normaliseProfileId(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') {
    throw new Error('Profile recordKey must be a string');
  }
  const normalised = value.trim().toLowerCase();
  if (normalised.length === 0) {
    throw new Error('Profile recordKey must not be empty');
  }
  return normalised;
}

function fixtureDatabase(database: unknown): EntityPersistenceDatabase {
  return database as EntityPersistenceDatabase;
}

function identityConstraintViolation(
  message: string,
): Error & { code: string } {
  return Object.assign(new Error(message), {
    code: 'SQLITE_CONSTRAINT_IDENTITY',
  });
}
