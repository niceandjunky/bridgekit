// SPDX-License-Identifier: Apache-2.0
import type {
  AsyncEntityPersistenceDatabase,
  CanonicalScalarType,
  ContractRegistry,
} from '@niceandjunky/bridgekit-engine';
import type {
  EntityPersistenceDatabase,
} from '@niceandjunky/bridgekit-engine';

const lifecycleColumns = ['id', 'created_at', 'updated_at', 'deleted_at'];

export function materialiseCanonicalPersonEmployee(
  db: EntityPersistenceDatabase | AsyncEntityPersistenceDatabase,
): void | Promise<void> {
  if ('execute' in db) {
    return materialiseCanonicalPersonEmployeeAsync(db);
  }
  const mappingColumns = new Set(
    (db.prepare('PRAGMA table_info(mappings)').all() as Array<{ name: string }>)
      .map(({ name }) => name),
  );
  const legacyColumnOrFallback = (
    column: string,
    fallback: string,
  ): string =>
    mappingColumns.has(column) ? column : fallback;
  const createdAt = legacyColumnOrFallback(
    'created_at',
    'CURRENT_TIMESTAMP',
  );
  const updatedAt = legacyColumnOrFallback('updated_at', createdAt);
  const archivedAt = legacyColumnOrFallback('archived_at', 'NULL');
  const needsLegacyRegistry =
    !mappingColumns.has('entity_id') || !mappingColumns.has('system_id');

  if (needsLegacyRegistry) {
    db.exec(`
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
      VALUES ('entity-employee', 'Employee', '{}')
      ON CONFLICT(id) DO NOTHING;
      INSERT INTO systems (id, name, type)
      VALUES ('system-learning', 'Learning', 'legacy')
      ON CONFLICT(id) DO NOTHING;
    `);
  }

  db.exec(`
    ALTER TABLE mappings RENAME TO mappings_before_canonical_identities;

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
      CHECK (state IN ('UNMAPPED', 'PENDING_MANUAL_REVIEW', 'MAPPED', 'ARCHIVED')),
      FOREIGN KEY (entity_id) REFERENCES entities(id),
      FOREIGN KEY (system_id) REFERENCES systems(id)
    );
  `);

  db.exec(`
    INSERT INTO mappings (
      id, entity_id, system_id, internal_id, external_id, identifier,
      state, created_at, updated_at, archived_at
    )
    SELECT
      id,
      ${legacyColumnOrFallback('entity_id', "'entity-employee'")},
      ${legacyColumnOrFallback('system_id', "'system-learning'")},
      internal_id,
      external_id,
      ${legacyColumnOrFallback('identifier', 'NULL')},
      ${legacyColumnOrFallback('state', "'MAPPED'")},
      ${createdAt},
      ${updatedAt},
      CASE
        WHEN ${legacyColumnOrFallback('state', "'MAPPED'")} = 'ARCHIVED'
          THEN COALESCE(${archivedAt}, ${updatedAt}, ${createdAt})
      END
    FROM mappings_before_canonical_identities;

    DROP TABLE mappings_before_canonical_identities;
  `);

  db.exec(`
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

    CREATE TABLE IF NOT EXISTS people (
      id TEXT PRIMARY KEY,
      first_name TEXT,
      last_name TEXT,
      email TEXT,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      deleted_at TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS employees (
      id TEXT PRIMARY KEY,
      employee_id TEXT,
      person_id TEXT NOT NULL,
      manager_employee_id TEXT,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      deleted_at TIMESTAMP,
      FOREIGN KEY (person_id) REFERENCES people(id),
      FOREIGN KEY (manager_employee_id) REFERENCES employees(id)
    );

    CREATE INDEX IF NOT EXISTS idx_people_email
      ON people(email)
      WHERE deleted_at IS NULL;
    CREATE INDEX IF NOT EXISTS idx_employees_person
      ON employees(person_id)
      WHERE deleted_at IS NULL;
    CREATE INDEX IF NOT EXISTS idx_employees_manager
      ON employees(manager_employee_id)
      WHERE deleted_at IS NULL;
  `);

}

async function materialiseCanonicalPersonEmployeeAsync(
  db: AsyncEntityPersistenceDatabase,
): Promise<void> {
  const mappingColumns = new Set(
    (await db.execute<{ name: string }>(
      'PRAGMA table_info(mappings)',
    )).rows.map(({ name }) => name),
  );
  const legacyColumnOrFallback = (
    column: string,
    fallback: string,
  ): string => mappingColumns.has(column) ? column : fallback;
  const createdAt = legacyColumnOrFallback(
    'created_at',
    'CURRENT_TIMESTAMP',
  );
  const updatedAt = legacyColumnOrFallback('updated_at', createdAt);
  const archivedAt = legacyColumnOrFallback('archived_at', 'NULL');
  const needsLegacyRegistry =
    !mappingColumns.has('entity_id') || !mappingColumns.has('system_id');

  if (needsLegacyRegistry) {
    await executeSqlScript(db, `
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
      VALUES ('entity-employee', 'Employee', '{}')
      ON CONFLICT(id) DO NOTHING;
      INSERT INTO systems (id, name, type)
      VALUES ('system-learning', 'Learning', 'legacy')
      ON CONFLICT(id) DO NOTHING;
    `);
  }

  await executeSqlScript(db, `
    ALTER TABLE mappings RENAME TO mappings_before_canonical_identities;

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
      CHECK (state IN ('UNMAPPED', 'PENDING_MANUAL_REVIEW', 'MAPPED', 'ARCHIVED')),
      FOREIGN KEY (entity_id) REFERENCES entities(id),
      FOREIGN KEY (system_id) REFERENCES systems(id)
    );

    INSERT INTO mappings (
      id, entity_id, system_id, internal_id, external_id, identifier,
      state, created_at, updated_at, archived_at
    )
    SELECT
      id,
      ${legacyColumnOrFallback('entity_id', "'entity-employee'")},
      ${legacyColumnOrFallback('system_id', "'system-learning'")},
      internal_id,
      external_id,
      ${legacyColumnOrFallback('identifier', 'NULL')},
      ${legacyColumnOrFallback('state', "'MAPPED'")},
      ${createdAt},
      ${updatedAt},
      CASE
        WHEN ${legacyColumnOrFallback('state', "'MAPPED'")} = 'ARCHIVED'
          THEN COALESCE(${archivedAt}, ${updatedAt}, ${createdAt})
      END
    FROM mappings_before_canonical_identities;

    DROP TABLE mappings_before_canonical_identities;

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

    CREATE TABLE IF NOT EXISTS people (
      id TEXT PRIMARY KEY,
      first_name TEXT,
      last_name TEXT,
      email TEXT,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      deleted_at TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS employees (
      id TEXT PRIMARY KEY,
      employee_id TEXT,
      person_id TEXT NOT NULL,
      manager_employee_id TEXT,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      deleted_at TIMESTAMP,
      FOREIGN KEY (person_id) REFERENCES people(id),
      FOREIGN KEY (manager_employee_id) REFERENCES employees(id)
    );

    CREATE INDEX IF NOT EXISTS idx_people_email
      ON people(email)
      WHERE deleted_at IS NULL;
    CREATE INDEX IF NOT EXISTS idx_employees_person
      ON employees(person_id)
      WHERE deleted_at IS NULL;
    CREATE INDEX IF NOT EXISTS idx_employees_manager
      ON employees(manager_employee_id)
      WHERE deleted_at IS NULL;
  `);
}

async function executeSqlScript(
  db: AsyncEntityPersistenceDatabase,
  sql: string,
): Promise<void> {
  for (const statement of sql.split(';')) {
    if (statement.trim().length > 0) {
      await db.execute(statement);
    }
  }
}

export function seedCanonicalPersonEmployeeRegistry(
  db: EntityPersistenceDatabase | AsyncEntityPersistenceDatabase,
): void | Promise<void> {
  if ('execute' in db) {
    return executeSqlScript(db, `
      INSERT INTO systems (id, name, type, enabled)
      VALUES ('system-hr', 'HR', 'postgres', 1)
      ON CONFLICT(id) DO NOTHING;

      INSERT INTO systems (id, name, type, enabled)
      VALUES ('system-learning', 'Learning', 'mysql', 1)
      ON CONFLICT(id) DO NOTHING;

      INSERT INTO entities (id, name, zod_schema)
      VALUES ('entity-person', 'Person', '{}')
      ON CONFLICT(id) DO NOTHING;

      INSERT INTO entities (id, name, zod_schema)
      VALUES (
        'entity-employee',
        'Employee',
        '{"identifierFields":["employeeId","email"],"externalIdField":"id"}'
      )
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
  db.exec(`
    INSERT INTO systems (id, name, type, enabled)
    VALUES ('system-hr', 'HR', 'postgres', 1)
    ON CONFLICT(id) DO NOTHING;

    INSERT INTO systems (id, name, type, enabled)
    VALUES ('system-learning', 'Learning', 'mysql', 1)
    ON CONFLICT(id) DO NOTHING;

    INSERT INTO entities (id, name, zod_schema)
    VALUES ('entity-person', 'Person', '{}')
    ON CONFLICT(id) DO NOTHING;

    INSERT INTO entities (id, name, zod_schema)
    VALUES (
      'entity-employee',
      'Employee',
      '{"identifierFields":["employeeId","email"],"externalIdField":"id"}'
    )
    ON CONFLICT(id) DO NOTHING;
  `);

  db.exec(`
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

export function validateCanonicalPersonEmployeeSchema(
  db: EntityPersistenceDatabase | AsyncEntityPersistenceDatabase,
  registry: ContractRegistry,
): void | Promise<void> {
  if ('execute' in db) {
    return validateCanonicalPersonEmployeeSchemaAsync(db, registry);
  }
  const personEntity = registry.getCanonicalEntity('Person');
  const employeeEntity = registry.getCanonicalEntity('Employee');
  validateEntityTable(
    db,
    personEntity.tableName,
    personEntity.fields
      .filter(({ persistence }) => persistence === 'persistent')
      .map(({ name, columnName, type }) => ({
        name: columnName ?? name,
        type: sqliteAffinity(type),
        required: false,
      })),
    [],
    [],
  );
  validateEntityTable(
    db,
    employeeEntity.tableName,
    [
      ...employeeEntity.fields
        .filter(({ persistence }) => persistence === 'persistent')
        .map(({ name, columnName, type }) => ({
          name: columnName ?? name,
          type: sqliteAffinity(type),
          required: false,
        })),
      ...employeeEntity.relationships
        .filter(({ persistence }) => persistence === 'persistent')
        .map(({ name, columnName }) => ({
          name: columnName ?? name,
          type: 'TEXT' as const,
          required: relationshipIsParent(
            employeeEntity.parentEntity,
            name,
            employeeEntity.relationships,
          ),
        })),
    ],
    employeeEntity.parentEntity === undefined
      ? []
      : employeeEntity.relationships
        .filter(({ targetEntity }) => targetEntity === employeeEntity.parentEntity)
        .filter(({ persistence }) => persistence === 'persistent')
        .map(({ name, columnName }) => columnName ?? name),
    [
      { column: 'person_id', table: personEntity.tableName },
      { column: 'manager_employee_id', table: employeeEntity.tableName },
    ],
  );
}

async function validateCanonicalPersonEmployeeSchemaAsync(
  db: AsyncEntityPersistenceDatabase,
  registry: ContractRegistry,
): Promise<void> {
  const personEntity = registry.getCanonicalEntity('Person');
  const employeeEntity = registry.getCanonicalEntity('Employee');
  await validateEntityTableAsync(
    db,
    personEntity.tableName,
    personEntity.fields
      .filter(({ persistence }) => persistence === 'persistent')
      .map(({ name, columnName, type }) => ({
        name: columnName ?? name,
        type: sqliteAffinity(type),
        required: false,
      })),
    [],
    [],
  );
  await validateEntityTableAsync(
    db,
    employeeEntity.tableName,
    [
      ...employeeEntity.fields
        .filter(({ persistence }) => persistence === 'persistent')
        .map(({ name, columnName, type }) => ({
          name: columnName ?? name,
          type: sqliteAffinity(type),
          required: false,
        })),
      ...employeeEntity.relationships
        .filter(({ persistence }) => persistence === 'persistent')
        .map(({ name, columnName }) => ({
          name: columnName ?? name,
          type: 'TEXT' as const,
          required: relationshipIsParent(
            employeeEntity.parentEntity,
            name,
            employeeEntity.relationships,
          ),
        })),
    ],
    employeeEntity.parentEntity === undefined
      ? []
      : employeeEntity.relationships
        .filter(({ targetEntity }) => targetEntity === employeeEntity.parentEntity)
        .filter(({ persistence }) => persistence === 'persistent')
        .map(({ name, columnName }) => columnName ?? name),
    [
      { column: 'person_id', table: personEntity.tableName },
      { column: 'manager_employee_id', table: employeeEntity.tableName },
    ],
  );
}

function validateEntityTable(
  db: EntityPersistenceDatabase,
  table: string,
  persistentColumns: readonly ExpectedColumn[],
  requiredRelationshipColumns: readonly string[],
  foreignKeys: readonly { column: string; table: string }[],
): void {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{
    name: string;
    type: string;
    notnull: number;
    pk: number;
  }>;
  const actualColumns = columns.map(({ name }) => name);
  const expectedColumns = [
    { name: lifecycleColumns[0]!, type: 'TEXT', required: false },
    ...persistentColumns,
    { name: lifecycleColumns[1]!, type: 'NUMERIC', required: true },
    { name: lifecycleColumns[2]!, type: 'NUMERIC', required: true },
    { name: lifecycleColumns[3]!, type: 'NUMERIC', required: false },
  ];
  if (
    actualColumns.length !== expectedColumns.length ||
    actualColumns.some(
      (column, index) => column !== expectedColumns[index]?.name,
    )
  ) {
    throw new Error(
      `APP schema drift for ${table}: expected columns ` +
        `${expectedColumns.map(({ name }) => name).join(', ')}`,
    );
  }

  if (columns.find(({ name }) => name === 'id')?.pk !== 1) {
    throw new Error(
      `APP schema drift for ${table}: id must be a primary key`,
    );
  }
  for (const column of [
    ...requiredRelationshipColumns,
    ...expectedColumns
      .filter(({ required }) => required)
      .map(({ name }) => name),
  ]) {
    if (columns.find((candidate) => candidate.name === column)?.notnull !== 1) {
      throw new Error(
        `APP schema drift for ${table}: ${column} must be NOT NULL`,
      );
    }
  }
  for (const expected of expectedColumns) {
    const actual = columns.find(({ name }) => name === expected.name);
    if (
      actual === undefined ||
      sqliteAffinityName(actual.type) !== expected.type
    ) {
      throw new Error(
        `APP schema drift for ${table}: ${expected.name} must use a ` +
          `${expected.type} type`,
      );
    }
  }

  const actualForeignKeys = db.prepare(`PRAGMA foreign_key_list(${table})`)
    .all() as Array<{ from: string; table: string; to: string }>;
  for (const expected of foreignKeys) {
    if (!actualForeignKeys.some((foreignKey) =>
      foreignKey.from === expected.column &&
      foreignKey.table === expected.table &&
      foreignKey.to === 'id',
    )) {
      throw new Error(
        `APP schema drift for ${table}: missing foreign key ${expected.column}`,
      );
    }
  }
}

async function validateEntityTableAsync(
  db: AsyncEntityPersistenceDatabase,
  table: string,
  persistentColumns: readonly ExpectedColumn[],
  requiredRelationshipColumns: readonly string[],
  foreignKeys: readonly { column: string; table: string }[],
): Promise<void> {
  const columns = (await db.execute<{
    name: string;
    type: string;
    notnull: number;
    pk: number;
  }>(`PRAGMA table_info(${table})`)).rows;
  const expectedColumns = [
    { name: lifecycleColumns[0]!, type: 'TEXT', required: false },
    ...persistentColumns,
    { name: lifecycleColumns[1]!, type: 'NUMERIC', required: true },
    { name: lifecycleColumns[2]!, type: 'NUMERIC', required: true },
    { name: lifecycleColumns[3]!, type: 'NUMERIC', required: false },
  ];
  const actualColumns = columns.map(({ name }) => name);
  if (
    actualColumns.length !== expectedColumns.length ||
    actualColumns.some(
      (column, index) => column !== expectedColumns[index]?.name,
    )
  ) {
    throw new Error(
      `APP schema drift for ${table}: expected columns ` +
        `${expectedColumns.map(({ name }) => name).join(', ')}`,
    );
  }
  if (columns.find(({ name }) => name === 'id')?.pk !== 1) {
    throw new Error(`APP schema drift for ${table}: id must be a primary key`);
  }
  for (const column of [
    ...requiredRelationshipColumns,
    ...expectedColumns
      .filter(({ required }) => required)
      .map(({ name }) => name),
  ]) {
    if (columns.find((candidate) => candidate.name === column)?.notnull !== 1) {
      throw new Error(
        `APP schema drift for ${table}: ${column} must be NOT NULL`,
      );
    }
  }
  for (const expected of expectedColumns) {
    const actual = columns.find(({ name }) => name === expected.name);
    if (
      actual === undefined ||
      sqliteAffinityName(actual.type) !== expected.type
    ) {
      throw new Error(
        `APP schema drift for ${table}: ${expected.name} must use a ` +
          `${expected.type} type`,
      );
    }
  }
  const actualForeignKeys = (await db.execute<{
    from: string;
    table: string;
    to: string;
  }>(`PRAGMA foreign_key_list(${table})`)).rows;
  for (const expected of foreignKeys) {
    if (!actualForeignKeys.some((foreignKey) =>
      foreignKey.from === expected.column &&
      foreignKey.table === expected.table &&
      foreignKey.to === 'id',
    )) {
      throw new Error(
        `APP schema drift for ${table}: missing foreign key ${expected.column}`,
      );
    }
  }
}

interface ExpectedColumn {
  readonly name: string;
  readonly type: 'TEXT' | 'INTEGER' | 'REAL' | 'NUMERIC';
  readonly required: boolean;
}

function sqliteAffinity(type: CanonicalScalarType): ExpectedColumn['type'] {
  if (type === 'integer' || type === 'boolean') {
    return 'INTEGER';
  }
  if (type === 'decimal') {
    return 'REAL';
  }
  return 'TEXT';
}

function sqliteAffinityName(type: string): ExpectedColumn['type'] {
  const declared = type.toUpperCase();
  if (declared.includes('INT')) {
    return 'INTEGER';
  }
  if (
    declared.includes('CHAR') ||
    declared.includes('CLOB') ||
    declared.includes('TEXT')
  ) {
    return 'TEXT';
  }
  if (
    declared.includes('REAL') ||
    declared.includes('FLOA') ||
    declared.includes('DOUB')
  ) {
    return 'REAL';
  }
  return 'NUMERIC';
}

function relationshipIsParent(
  parentEntity: string | undefined,
  relationshipName: string,
  relationships: readonly {
    name: string;
    targetEntity: string;
  }[],
): boolean {
  return parentEntity !== undefined &&
    relationships.some((relationship) =>
      relationship.name === relationshipName &&
      relationship.targetEntity === parentEntity,
    );
}
