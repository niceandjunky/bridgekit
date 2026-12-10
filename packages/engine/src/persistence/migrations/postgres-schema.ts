// SPDX-License-Identifier: Apache-2.0
import type {
  AsyncEntityPersistenceDatabase,
  AsyncEntityPersistenceSession,
} from '../../contracts/entity-persistence.js';

const POSTGRES_SCHEMA_VERSIONS = [
  1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13,
  15, 16, 17, 18, 19, 20, 21, 22, 23, 24,
] as const;

const POSTGRES_APP_SCHEMA = `
  CREATE TABLE IF NOT EXISTS _schema_version (
    version INTEGER PRIMARY KEY,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS triggers (
    id TEXT PRIMARY KEY,
    source_system TEXT NOT NULL,
    event_type TEXT NOT NULL,
    source_id TEXT NOT NULL,
    raw_payload TEXT NOT NULL,
    idempotency_key TEXT UNIQUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    status TEXT NOT NULL DEFAULT 'pending',
    processing_started_at TIMESTAMPTZ,
    processing_attempts INTEGER NOT NULL DEFAULT 0,
    processing_error TEXT,
    UNIQUE(source_system, source_id)
  );

  CREATE TABLE IF NOT EXISTS actions (
    id TEXT PRIMARY KEY,
    transaction_id TEXT NOT NULL,
    action_index INTEGER NOT NULL DEFAULT 0,
    target_system TEXT,
    transformed_payload TEXT,
    status TEXT NOT NULL DEFAULT 'PENDING',
    idempotency_key TEXT UNIQUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    operation TEXT,
    target_id TEXT,
    mapping_intent TEXT,
    delivery_attempts INTEGER NOT NULL DEFAULT 0,
    delivery_started_at TIMESTAMPTZ,
    delivery_phase TEXT NOT NULL DEFAULT 'DELIVERY',
    delivery_completed_at TIMESTAMPTZ,
    delivery_http_status INTEGER,
    delivery_external_id TEXT,
    delivery_response_payload TEXT,
    delivery_error TEXT,
    dependency_action_indexes TEXT,
    desire_entity_id TEXT,
    desire_internal_id TEXT,
    desire_source_system_id TEXT,
    desire_source_external_id TEXT,
    desire_target_system_id TEXT,
    desire_generation INTEGER,
    UNIQUE(transaction_id, action_index),
    FOREIGN KEY (transaction_id) REFERENCES triggers(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS results (
    id TEXT PRIMARY KEY,
    transaction_id TEXT NOT NULL,
    action_index INTEGER NOT NULL DEFAULT 0,
    http_status INTEGER,
    response_payload TEXT,
    status TEXT DEFAULT 'pending',
    message TEXT,
    idempotency_key TEXT UNIQUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(transaction_id, action_index),
    FOREIGN KEY (transaction_id) REFERENCES triggers(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS action_delivery_attempts (
    id TEXT PRIMARY KEY,
    action_id TEXT NOT NULL,
    attempt_number INTEGER NOT NULL,
    phase TEXT NOT NULL,
    status TEXT NOT NULL,
    ambiguous INTEGER NOT NULL DEFAULT 0,
    http_status INTEGER,
    response_payload TEXT,
    message TEXT,
    idempotency_key TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(action_id, attempt_number),
    FOREIGN KEY (action_id) REFERENCES actions(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS dedup_cache (
    source_system TEXT NOT NULL,
    source_id TEXT NOT NULL,
    seen_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY(source_system, source_id)
  );

  CREATE TABLE IF NOT EXISTS systems (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    type TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS entities (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    zod_schema TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS mappings (
    id TEXT PRIMARY KEY,
    entity_id TEXT NOT NULL REFERENCES entities(id),
    system_id TEXT NOT NULL REFERENCES systems(id),
    internal_id TEXT NOT NULL,
    external_id TEXT NOT NULL,
    identifier TEXT,
    state TEXT NOT NULL DEFAULT 'UNMAPPED',
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    archived_at TIMESTAMPTZ,
    UNIQUE(entity_id, system_id, internal_id, external_id),
    CHECK (state IN (
      'UNMAPPED', 'PENDING_MANUAL_REVIEW', 'MAPPED', 'ARCHIVED'
    ))
  );

  CREATE TABLE IF NOT EXISTS polling_runs (
    id TEXT PRIMARY KEY,
    system_id TEXT NOT NULL REFERENCES systems(id),
    entity_id TEXT REFERENCES entities(id),
    started_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    completed_at TIMESTAMPTZ,
    record_count INTEGER NOT NULL DEFAULT 0,
    error_message TEXT,
    status TEXT NOT NULL DEFAULT 'RUNNING',
    sync_run_id TEXT,
    CHECK (status IN ('RUNNING', 'SUCCESS', 'PARTIAL', 'FAILED'))
  );

  CREATE TABLE IF NOT EXISTS reconciliation_runs (
    id TEXT PRIMARY KEY,
    source_system_id TEXT NOT NULL REFERENCES systems(id),
    target_system_id TEXT NOT NULL REFERENCES systems(id),
    entity_id TEXT NOT NULL REFERENCES entities(id),
    started_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    completed_at TIMESTAMPTZ,
    matched_count INTEGER NOT NULL DEFAULT 0,
    unmapped_count INTEGER NOT NULL DEFAULT 0,
    pending_manual_review_count INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'RUNNING',
    policy_satisfied INTEGER,
    status_message TEXT,
    CHECK (status IN ('RUNNING', 'SUCCESS', 'PARTIAL')),
    CHECK (policy_satisfied IN (0, 1) OR policy_satisfied IS NULL)
  );

  CREATE TABLE IF NOT EXISTS sync_logs (
    id TEXT PRIMARY KEY,
    system_id TEXT NOT NULL REFERENCES systems(id),
    entity_id TEXT NOT NULL REFERENCES entities(id),
    external_id TEXT NOT NULL,
    identifier TEXT,
    payload TEXT,
    identity_projection TEXT NOT NULL,
    transfer_projection TEXT NOT NULL,
    source_representation TEXT NOT NULL,
    observation_metadata TEXT,
    sync_run_id TEXT NOT NULL,
    polling_run_id TEXT NOT NULL REFERENCES polling_runs(id),
    reconciliation_state TEXT NOT NULL DEFAULT 'UNMAPPED',
    reconciled_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    source_version_kind TEXT,
    source_version TEXT,
    UNIQUE(system_id, entity_id, external_id, sync_run_id),
    UNIQUE(polling_run_id, external_id),
    CHECK (reconciliation_state IN (
      'UNMAPPED', 'PENDING_MANUAL_REVIEW', 'MAPPED'
    ))
  );

  CREATE TABLE IF NOT EXISTS sync_schedules (
    process_name TEXT PRIMARY KEY,
    source_system TEXT NOT NULL,
    event_type TEXT NOT NULL,
    bootstrap_policy TEXT NOT NULL DEFAULT 'none',
    recurrence TEXT NOT NULL,
    time_zone TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    next_due_at TIMESTAMPTZ NOT NULL,
    last_occurrence_at TIMESTAMPTZ,
    active_run_id TEXT,
    lease_owner TEXT,
    lease_expires_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    bootstrap_was_enabled INTEGER,
    revision INTEGER NOT NULL DEFAULT 0 CHECK (revision >= 0),
    CHECK (enabled IN (0, 1)),
    CHECK (bootstrap_policy IN ('none', 'required-once'))
  );

  CREATE TABLE IF NOT EXISTS sync_runs (
    id TEXT PRIMARY KEY,
    process_name TEXT NOT NULL REFERENCES sync_schedules(process_name),
    scheduled_occurrence_at TIMESTAMPTZ NOT NULL,
    trigger_id TEXT NOT NULL UNIQUE REFERENCES triggers(id),
    phase TEXT NOT NULL DEFAULT 'PENDING_POLL',
    attempts INTEGER NOT NULL DEFAULT 0,
    lease_owner TEXT,
    lease_expires_at TIMESTAMPTZ,
    error_message TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    completed_at TIMESTAMPTZ,
    UNIQUE(process_name, scheduled_occurrence_at)
  );

  CREATE TABLE IF NOT EXISTS sync_bootstrap_runs (
    id TEXT PRIMARY KEY,
    process_name TEXT NOT NULL,
    source_system_id TEXT NOT NULL,
    target_system_id TEXT,
    entity_id TEXT,
    sync_run_id TEXT NOT NULL,
    schedule_was_enabled INTEGER,
    source_polling_run_id TEXT,
    target_polling_run_id TEXT,
    status TEXT NOT NULL DEFAULT 'BOOTSTRAPPING',
    report TEXT,
    error_message TEXT,
    started_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    completed_at TIMESTAMPTZ,
    activated_by TEXT,
    activation_reason TEXT,
    activated_source_polling_run_id TEXT,
    activated_target_polling_run_id TEXT,
    maximum_snapshot_age_ms BIGINT,
    activated_at TIMESTAMPTZ,
    delivery_status TEXT NOT NULL DEFAULT 'PENDING',
    delivery_error TEXT,
    CHECK (status IN (
      'AWAITING_START',
      'BOOTSTRAPPING',
      'AWAITING_REVIEW',
      'AWAITING_ACTIVATION',
      'SUCCESS',
      'FAILED'
    )),
    CHECK (
      schedule_was_enabled IS NULL OR
      schedule_was_enabled IN (0, 1)
    )
  );

  CREATE TABLE IF NOT EXISTS sync_bootstrap_outcomes (
    bootstrap_run_id TEXT NOT NULL REFERENCES sync_bootstrap_runs(id)
      ON DELETE CASCADE,
    system_id TEXT NOT NULL,
    external_id TEXT NOT NULL,
    outcome TEXT NOT NULL,
    reason TEXT NOT NULL,
    candidate_ids TEXT NOT NULL,
    evidence TEXT NOT NULL DEFAULT '{}',
    proposal TEXT NOT NULL DEFAULT '{}',
    PRIMARY KEY(bootstrap_run_id, system_id, external_id),
    CHECK (outcome IN (
      'AUTO_MATCH', 'PLANNED_CREATE', 'UNMANAGED', 'PENDING_MANUAL_REVIEW'
    ))
  );

  CREATE TABLE IF NOT EXISTS sync_bootstrap_review_cases (
    id TEXT PRIMARY KEY,
    bootstrap_run_id TEXT NOT NULL REFERENCES sync_bootstrap_runs(id)
      ON DELETE CASCADE,
    system_id TEXT NOT NULL,
    external_id TEXT NOT NULL,
    reason TEXT NOT NULL,
    candidate_ids TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'OPEN',
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    evidence TEXT NOT NULL DEFAULT '{}',
    proposal TEXT NOT NULL DEFAULT '{}',
    outcome TEXT,
    required_for_activation INTEGER NOT NULL DEFAULT 1,
    snapshot_status TEXT NOT NULL DEFAULT 'CURRENT',
    decision TEXT,
    decision_reason TEXT,
    reviewer TEXT,
    decided_at TIMESTAMPTZ,
    approved_source_polling_run_id TEXT,
    approved_target_polling_run_id TEXT,
    approval_valid INTEGER NOT NULL DEFAULT 0,
    updated_at TIMESTAMPTZ,
    UNIQUE(bootstrap_run_id, system_id, external_id),
    CHECK (state IN ('OPEN', 'RESOLVED'))
  );

  CREATE TABLE IF NOT EXISTS desire_observations (
    id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
    entity_id TEXT NOT NULL,
    internal_id TEXT,
    source_system_id TEXT NOT NULL,
    source_external_id TEXT NOT NULL,
    target_system_id TEXT NOT NULL,
    source_version_kind TEXT,
    source_version TEXT,
    observed_at TIMESTAMPTZ NOT NULL,
    complete_snapshot INTEGER NOT NULL,
    desired_signature TEXT NOT NULL,
    generation INTEGER NOT NULL DEFAULT 1,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(
      entity_id,
      source_system_id,
      source_external_id,
      target_system_id
    ),
    CHECK (complete_snapshot IN (0, 1)),
    CHECK (
      (source_version_kind IS NULL AND source_version IS NULL)
      OR (
        source_version_kind IN ('timestamp', 'integer')
        AND source_version IS NOT NULL
      )
    )
  );

  CREATE INDEX IF NOT EXISTS idx_triggers_source_created
    ON triggers(source_system, created_at);
  CREATE INDEX IF NOT EXISTS idx_triggers_status ON triggers(status);
  CREATE INDEX IF NOT EXISTS idx_actions_transaction_id
    ON actions(transaction_id);
  CREATE INDEX IF NOT EXISTS idx_actions_status ON actions(status);
  CREATE INDEX IF NOT EXISTS idx_actions_status_updated_at
    ON actions(status, updated_at);
  CREATE INDEX IF NOT EXISTS idx_actions_desire_generation ON actions(
    desire_entity_id,
    desire_source_system_id,
    desire_source_external_id,
    desire_target_system_id,
    desire_generation,
    status
  );
  CREATE INDEX IF NOT EXISTS idx_results_transaction_id
    ON results(transaction_id);
  CREATE INDEX IF NOT EXISTS idx_results_status ON results(status);
  CREATE INDEX IF NOT EXISTS idx_action_delivery_attempts_action
    ON action_delivery_attempts(action_id, attempt_number);
  CREATE INDEX IF NOT EXISTS idx_dedup_cache_seen_at ON dedup_cache(seen_at);
  CREATE UNIQUE INDEX IF NOT EXISTS
    idx_mappings_one_mapped_external_record
    ON mappings(entity_id, system_id, external_id)
    WHERE state = 'MAPPED';
  CREATE UNIQUE INDEX IF NOT EXISTS idx_mappings_one_mapped_per_canonical
    ON mappings(entity_id, system_id, internal_id)
    WHERE state = 'MAPPED';
  CREATE INDEX IF NOT EXISTS idx_mappings_entity ON mappings(entity_id);
  CREATE INDEX IF NOT EXISTS idx_mappings_system ON mappings(system_id);
  CREATE INDEX IF NOT EXISTS idx_mappings_lookup
    ON mappings(entity_id, system_id, external_id);
  CREATE INDEX IF NOT EXISTS idx_polling_runs_system
    ON polling_runs(system_id, started_at);
  CREATE INDEX IF NOT EXISTS idx_polling_runs_snapshot_identity
    ON polling_runs(system_id, entity_id, sync_run_id, status);
  CREATE INDEX IF NOT EXISTS idx_reconciliation_runs_entity
    ON reconciliation_runs(entity_id, started_at);
  CREATE INDEX IF NOT EXISTS idx_sync_logs_run ON sync_logs(sync_run_id);
  CREATE INDEX IF NOT EXISTS idx_sync_logs_polling_run
    ON sync_logs(polling_run_id);
  CREATE INDEX IF NOT EXISTS idx_sync_logs_lookup
    ON sync_logs(system_id, entity_id, external_id);
  CREATE INDEX IF NOT EXISTS idx_sync_schedules_due
    ON sync_schedules(enabled, next_due_at);
  CREATE INDEX IF NOT EXISTS idx_sync_runs_active
    ON sync_runs(process_name, completed_at, lease_expires_at);
  CREATE INDEX IF NOT EXISTS idx_sync_bootstrap_process
    ON sync_bootstrap_runs(process_name, status, started_at);
  CREATE UNIQUE INDEX IF NOT EXISTS idx_sync_bootstrap_waiting_start
    ON sync_bootstrap_runs(process_name)
    WHERE status = 'AWAITING_START';
  CREATE INDEX IF NOT EXISTS idx_sync_bootstrap_review_state
    ON sync_bootstrap_review_cases(state, created_at);
  CREATE INDEX IF NOT EXISTS idx_desire_observations_internal
    ON desire_observations(
      entity_id, internal_id, target_system_id, generation
    );
`;

export async function migratePostgresAppSchema(
  session: AsyncEntityPersistenceSession,
): Promise<void> {
  await session.transaction(async (transaction) => {
    await transaction.execute(
      'SELECT pg_advisory_xact_lock(70102, 24024)',
    );
    await migratePostgresAppSchemaInTransaction(transaction);
  });
}

export async function migratePostgresAppSchemaInTransaction(
  transaction: AsyncEntityPersistenceDatabase,
): Promise<void> {
  await transaction.execute(POSTGRES_APP_SCHEMA);
  for (const version of POSTGRES_SCHEMA_VERSIONS) {
    await transaction.execute(`
      INSERT INTO _schema_version (version)
      VALUES (?)
      ON CONFLICT(version) DO NOTHING
    `, [version]);
  }
  await validatePostgresAppSchema(transaction);
}

async function validatePostgresAppSchema(
  database: AsyncEntityPersistenceDatabase,
): Promise<void> {
  const required = [
    '_schema_version',
    'triggers',
    'actions',
    'results',
    'action_delivery_attempts',
    'dedup_cache',
    'systems',
    'entities',
    'mappings',
    'polling_runs',
    'reconciliation_runs',
    'sync_logs',
    'sync_schedules',
    'sync_runs',
    'sync_bootstrap_runs',
    'sync_bootstrap_outcomes',
    'sync_bootstrap_review_cases',
    'desire_observations',
  ];
  const tables = await database.execute<{ table_name: string }>(`
    SELECT table_name
    FROM information_schema.tables
    WHERE table_schema = 'public'
      AND table_name IN (
        ?, ?, ?, ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?, ?, ?, ?
      )
  `, required);
  const actual = new Set(tables.rows.map(({ table_name }) => table_name));
  const missing = required.filter((table) => !actual.has(table));
  if (missing.length > 0) {
    throw new Error(
      `PostgreSQL APP schema validation failed; missing ${missing.join(', ')}`,
    );
  }

  const expectedColumns: Readonly<Record<string, readonly string[]>> = {
    _schema_version: ['version', 'applied_at'],
    triggers: [
      'id', 'source_system', 'event_type', 'source_id', 'raw_payload',
      'idempotency_key', 'created_at', 'status', 'processing_started_at',
      'processing_attempts', 'processing_error',
    ],
    actions: [
      'id', 'transaction_id', 'action_index', 'target_system',
      'transformed_payload', 'status', 'idempotency_key', 'created_at',
      'updated_at', 'operation', 'target_id', 'mapping_intent',
      'delivery_attempts', 'delivery_started_at', 'delivery_phase',
      'delivery_completed_at', 'delivery_http_status',
      'delivery_external_id', 'delivery_response_payload', 'delivery_error',
      'dependency_action_indexes', 'desire_entity_id', 'desire_internal_id',
      'desire_source_system_id', 'desire_source_external_id',
      'desire_target_system_id', 'desire_generation',
    ],
    results: [
      'id', 'transaction_id', 'action_index', 'http_status',
      'response_payload', 'status', 'message', 'idempotency_key', 'created_at',
    ],
    action_delivery_attempts: [
      'id', 'action_id', 'attempt_number', 'phase', 'status', 'ambiguous',
      'http_status', 'response_payload', 'message', 'idempotency_key',
      'created_at',
    ],
    dedup_cache: ['source_system', 'source_id', 'seen_at'],
    systems: ['id', 'name', 'type', 'enabled', 'created_at'],
    entities: ['id', 'name', 'zod_schema', 'created_at'],
    mappings: [
      'id', 'entity_id', 'system_id', 'internal_id', 'external_id',
      'identifier', 'state', 'created_at', 'updated_at', 'archived_at',
    ],
    polling_runs: [
      'id', 'system_id', 'entity_id', 'started_at', 'completed_at',
      'record_count', 'error_message', 'status', 'sync_run_id',
    ],
    reconciliation_runs: [
      'id', 'source_system_id', 'target_system_id', 'entity_id', 'started_at',
      'completed_at', 'matched_count', 'unmapped_count',
      'pending_manual_review_count', 'status', 'policy_satisfied',
      'status_message',
    ],
    sync_logs: [
      'id', 'system_id', 'entity_id', 'external_id', 'identifier', 'payload',
      'identity_projection', 'transfer_projection', 'source_representation',
      'observation_metadata', 'sync_run_id', 'polling_run_id',
      'reconciliation_state', 'reconciled_at', 'created_at',
      'source_version_kind', 'source_version',
    ],
    sync_schedules: [
      'process_name', 'source_system', 'event_type', 'bootstrap_policy',
      'recurrence', 'time_zone', 'enabled', 'next_due_at',
      'last_occurrence_at', 'active_run_id', 'lease_owner',
      'lease_expires_at', 'created_at', 'updated_at',
      'bootstrap_was_enabled', 'revision',
    ],
    sync_runs: [
      'id', 'process_name', 'phase', 'attempts', 'lease_owner',
      'lease_expires_at', 'completed_at', 'scheduled_occurrence_at',
      'trigger_id', 'error_message', 'created_at', 'updated_at',
    ],
    sync_bootstrap_runs: [
      'id', 'process_name', 'source_system_id', 'target_system_id',
      'entity_id', 'sync_run_id', 'schedule_was_enabled',
      'source_polling_run_id', 'target_polling_run_id', 'status', 'report',
      'error_message', 'started_at', 'completed_at', 'activated_by',
      'activation_reason', 'activated_source_polling_run_id',
      'activated_target_polling_run_id', 'maximum_snapshot_age_ms',
      'activated_at', 'delivery_status', 'delivery_error',
    ],
    sync_bootstrap_outcomes: [
      'bootstrap_run_id', 'system_id', 'external_id', 'outcome', 'reason',
      'candidate_ids', 'evidence', 'proposal',
    ],
    sync_bootstrap_review_cases: [
      'id', 'bootstrap_run_id', 'system_id', 'external_id', 'reason',
      'candidate_ids', 'state', 'created_at', 'evidence', 'proposal',
      'outcome', 'required_for_activation', 'snapshot_status', 'decision',
      'decision_reason', 'reviewer', 'decided_at',
      'approved_source_polling_run_id', 'approved_target_polling_run_id',
      'approval_valid', 'updated_at',
    ],
    desire_observations: [
      'id', 'entity_id', 'internal_id', 'source_system_id',
      'source_external_id', 'target_system_id', 'source_version_kind',
      'source_version', 'observed_at', 'complete_snapshot',
      'desired_signature', 'generation', 'updated_at',
    ],
  };
  const columnRows = (await database.execute<{
    table_name: string;
    column_name: string;
  }>(`
    SELECT table_name, column_name
    FROM information_schema.columns
    WHERE table_schema = 'public'
  `)).rows;
  for (const [table, columns] of Object.entries(expectedColumns)) {
    const actualColumns = new Set(
      columnRows
        .filter(({ table_name }) => table_name === table)
        .map(({ column_name }) => column_name),
    );
    const missingColumns = columns.filter((column) =>
      !actualColumns.has(column),
    );
    if (missingColumns.length > 0) {
      throw new Error(
        `PostgreSQL APP schema validation failed for ${table}; missing ` +
          missingColumns.join(', '),
      );
    }
  }

  const expectedIndexes = [
    'idx_triggers_source_created',
    'idx_triggers_status',
    'idx_actions_transaction_id',
    'idx_actions_status',
    'idx_actions_status_updated_at',
    'idx_actions_desire_generation',
    'idx_results_transaction_id',
    'idx_results_status',
    'idx_action_delivery_attempts_action',
    'idx_dedup_cache_seen_at',
    'idx_mappings_one_mapped_external_record',
    'idx_mappings_one_mapped_per_canonical',
    'idx_mappings_entity',
    'idx_mappings_system',
    'idx_mappings_lookup',
    'idx_polling_runs_system',
    'idx_polling_runs_snapshot_identity',
    'idx_reconciliation_runs_entity',
    'idx_sync_logs_run',
    'idx_sync_logs_polling_run',
    'idx_sync_logs_lookup',
    'idx_sync_schedules_due',
    'idx_sync_runs_active',
    'idx_sync_bootstrap_process',
    'idx_sync_bootstrap_waiting_start',
    'idx_sync_bootstrap_review_state',
    'idx_desire_observations_internal',
  ];
  const indexes = await database.execute<{ indexname: string }>(`
    SELECT indexname
    FROM pg_indexes
    WHERE schemaname = 'public'
      AND indexname IN (
        ?, ?, ?, ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?, ?, ?, ?
      )
  `, expectedIndexes);
  const actualIndexes = new Set(
    indexes.rows.map(({ indexname }) => indexname),
  );
  const missingIndexes = expectedIndexes.filter((index) =>
    !actualIndexes.has(index),
  );
  if (missingIndexes.length > 0) {
    throw new Error(
      'PostgreSQL APP schema validation failed; missing indexes ' +
        missingIndexes.join(', '),
    );
  }

  const foreignKeys = (await database.execute<{
    table_name: string;
    column_name: string;
    foreign_table_name: string;
  }>(`
    SELECT
        usage.table_name,
        usage.column_name,
        target.table_name AS foreign_table_name
    FROM information_schema.referential_constraints AS reference
    INNER JOIN information_schema.key_column_usage AS usage
        ON usage.constraint_name = reference.constraint_name
     AND usage.constraint_schema = reference.constraint_schema
    INNER JOIN information_schema.constraint_column_usage AS target
        ON target.constraint_name = reference.unique_constraint_name
     AND target.constraint_schema = reference.unique_constraint_schema
    WHERE usage.table_schema = 'public'
  `)).rows;
  const expectedForeignKeys = [
    ['actions', 'transaction_id', 'triggers'],
    ['results', 'transaction_id', 'triggers'],
    ['action_delivery_attempts', 'action_id', 'actions'],
    ['mappings', 'entity_id', 'entities'],
    ['mappings', 'system_id', 'systems'],
    ['polling_runs', 'system_id', 'systems'],
    ['polling_runs', 'entity_id', 'entities'],
    ['reconciliation_runs', 'source_system_id', 'systems'],
    ['reconciliation_runs', 'target_system_id', 'systems'],
    ['reconciliation_runs', 'entity_id', 'entities'],
    ['sync_logs', 'system_id', 'systems'],
    ['sync_logs', 'entity_id', 'entities'],
    ['sync_logs', 'polling_run_id', 'polling_runs'],
    ['sync_runs', 'process_name', 'sync_schedules'],
    ['sync_runs', 'trigger_id', 'triggers'],
    ['sync_bootstrap_outcomes', 'bootstrap_run_id', 'sync_bootstrap_runs'],
    ['sync_bootstrap_review_cases', 'bootstrap_run_id', 'sync_bootstrap_runs'],
  ];
  const missingForeignKeys = expectedForeignKeys.filter(([table, column,
    target]) =>
    !foreignKeys.some((foreignKey) =>
        foreignKey.table_name === table &&
        foreignKey.column_name === column &&
        foreignKey.foreign_table_name === target,
    ),
  );
  if (missingForeignKeys.length > 0) {
    throw new Error(
        'PostgreSQL APP schema validation failed; missing foreign keys ' +
          missingForeignKeys.map((key) => key.join('.')).join(', '),
    );
  }

  const history = await database.execute<{ version: number }>(
    'SELECT version FROM _schema_version',
  );
  const appliedVersions = history.rows.map(({ version }) =>
    Number(version),
  );
  const missingVersions = POSTGRES_SCHEMA_VERSIONS.filter((version) =>
    !appliedVersions.includes(version),
  );
  if (missingVersions.length > 0) {
    throw new Error(
      'PostgreSQL APP migration history validation failed; missing ' +
        missingVersions.join(', '),
    );
  }
}
