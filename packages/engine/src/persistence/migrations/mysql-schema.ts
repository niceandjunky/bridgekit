// SPDX-License-Identifier: Apache-2.0
import type {
  AsyncEntityPersistenceDatabase,
} from '../../contracts/entity-persistence.js';

const MYSQL_SCHEMA_VERSIONS = [
  1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13,
  15, 16, 17, 18, 19, 20, 21, 22, 23, 24,
] as const;

const MYSQL_APP_SCHEMA = [
  `
    CREATE TABLE IF NOT EXISTS _schema_version (
      version INTEGER PRIMARY KEY,
      applied_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6)
    )
  `,
  `
    CREATE TABLE IF NOT EXISTS triggers (
      id VARCHAR(128) BINARY PRIMARY KEY,
      source_system VARCHAR(128) BINARY NOT NULL,
      event_type VARCHAR(128) BINARY NOT NULL,
      source_id VARCHAR(128) BINARY NOT NULL,
      raw_payload LONGTEXT NOT NULL,
      idempotency_key VARCHAR(255) BINARY UNIQUE,
      created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
      status VARCHAR(32) NOT NULL DEFAULT 'pending',
      processing_started_at DATETIME(6),
      processing_attempts INTEGER NOT NULL DEFAULT 0,
      processing_error LONGTEXT,
      UNIQUE KEY uq_triggers_source (source_system, source_id),
      INDEX idx_triggers_source_created (source_system, created_at),
      INDEX idx_triggers_status (status)
    )
  `,
  `
    CREATE TABLE IF NOT EXISTS actions (
      id VARCHAR(128) BINARY PRIMARY KEY,
      transaction_id VARCHAR(128) BINARY NOT NULL,
      action_index INTEGER NOT NULL DEFAULT 0,
      target_system VARCHAR(128) BINARY,
      transformed_payload LONGTEXT,
      status VARCHAR(32) NOT NULL DEFAULT 'PENDING',
      idempotency_key VARCHAR(255) BINARY UNIQUE,
      created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
      updated_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
      operation VARCHAR(255) BINARY,
      target_id VARCHAR(128) BINARY,
      mapping_intent LONGTEXT,
      delivery_attempts INTEGER NOT NULL DEFAULT 0,
      delivery_started_at DATETIME(6),
      delivery_phase VARCHAR(32) NOT NULL DEFAULT 'DELIVERY',
      delivery_completed_at DATETIME(6),
      delivery_http_status INTEGER,
      delivery_external_id VARCHAR(128) BINARY,
      delivery_response_payload LONGTEXT,
      delivery_error LONGTEXT,
      dependency_action_indexes LONGTEXT,
      desire_entity_id VARCHAR(128) BINARY,
      desire_internal_id VARCHAR(128) BINARY,
      desire_source_system_id VARCHAR(128) BINARY,
      desire_source_external_id VARCHAR(128) BINARY,
      desire_target_system_id VARCHAR(128) BINARY,
      desire_generation INTEGER,
      UNIQUE KEY uq_actions_transaction_index (transaction_id, action_index),
      INDEX idx_actions_transaction_id (transaction_id),
      INDEX idx_actions_status (status),
      INDEX idx_actions_status_updated_at (status, updated_at),
      INDEX idx_actions_desire_generation (
        desire_entity_id,
        desire_source_system_id,
        desire_source_external_id,
        desire_target_system_id,
        desire_generation,
        status
      ),
      FOREIGN KEY (transaction_id) REFERENCES triggers(id)
        ON DELETE CASCADE
    )
  `,
  `
    CREATE TABLE IF NOT EXISTS results (
      id VARCHAR(128) BINARY PRIMARY KEY,
      transaction_id VARCHAR(128) BINARY NOT NULL,
      action_index INTEGER NOT NULL DEFAULT 0,
      http_status INTEGER,
      response_payload LONGTEXT,
      status VARCHAR(32) DEFAULT 'pending',
      message LONGTEXT,
      idempotency_key VARCHAR(255) BINARY UNIQUE,
      created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
      UNIQUE KEY uq_results_transaction_index (
        transaction_id, action_index
      ),
      INDEX idx_results_transaction_id (transaction_id),
      INDEX idx_results_status (status),
      FOREIGN KEY (transaction_id) REFERENCES triggers(id)
        ON DELETE CASCADE
    )
  `,
  `
    CREATE TABLE IF NOT EXISTS action_delivery_attempts (
      id VARCHAR(128) BINARY PRIMARY KEY,
      action_id VARCHAR(128) BINARY NOT NULL,
      attempt_number INTEGER NOT NULL,
      phase VARCHAR(32) NOT NULL,
      status VARCHAR(32) NOT NULL,
      ambiguous BOOLEAN NOT NULL DEFAULT FALSE,
      http_status INTEGER,
      response_payload LONGTEXT,
      message LONGTEXT,
      idempotency_key VARCHAR(255) BINARY,
      created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
      UNIQUE KEY uq_attempt_action_number (action_id, attempt_number),
      INDEX idx_action_delivery_attempts_action (action_id, attempt_number),
      FOREIGN KEY (action_id) REFERENCES actions(id) ON DELETE CASCADE
    )
  `,
  `
    CREATE TABLE IF NOT EXISTS dedup_cache (
      source_system VARCHAR(128) BINARY NOT NULL,
      source_id VARCHAR(128) BINARY NOT NULL,
      seen_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
      PRIMARY KEY (source_system, source_id),
      INDEX idx_dedup_cache_seen_at (seen_at)
    )
  `,
  `
    CREATE TABLE IF NOT EXISTS systems (
      id VARCHAR(128) BINARY PRIMARY KEY,
      name VARCHAR(255) NOT NULL UNIQUE,
      type VARCHAR(64) BINARY NOT NULL,
      enabled BOOLEAN NOT NULL DEFAULT TRUE,
      created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
      CHECK (enabled IN (0, 1))
    )
  `,
  `
    CREATE TABLE IF NOT EXISTS entities (
      id VARCHAR(128) BINARY PRIMARY KEY,
      name VARCHAR(255) NOT NULL UNIQUE,
      zod_schema LONGTEXT NOT NULL,
      created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6)
    )
  `,
  `
    CREATE TABLE IF NOT EXISTS mappings (
      id VARCHAR(128) BINARY PRIMARY KEY,
      entity_id VARCHAR(128) BINARY NOT NULL,
      system_id VARCHAR(128) BINARY NOT NULL,
      internal_id VARCHAR(128) BINARY NOT NULL,
      external_id VARCHAR(128) BINARY NOT NULL,
      identifier VARCHAR(255) BINARY,
      state VARCHAR(32) BINARY NOT NULL DEFAULT 'UNMAPPED',
      created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
      updated_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
      archived_at DATETIME(6),
      mapping_history_key CHAR(64) AS (
        SHA2(
          CONCAT(
            entity_id, CHAR(31), system_id, CHAR(31),
            internal_id, CHAR(31), external_id
          ),
          256
        )
      ) STORED,
      active_external_key CHAR(64) AS (
        CASE WHEN state = 'MAPPED' THEN SHA2(
          CONCAT(
            entity_id, CHAR(31), system_id, CHAR(31), external_id
          ),
          256
        ) ELSE NULL END
      ) STORED,
      active_internal_key CHAR(64) AS (
        CASE WHEN state = 'MAPPED' THEN SHA2(
          CONCAT(
            entity_id, CHAR(31), system_id, CHAR(31), internal_id
          ),
          256
        ) ELSE NULL END
      ) STORED,
      UNIQUE KEY uq_mappings_history (mapping_history_key),
      UNIQUE KEY idx_mappings_one_mapped_external_record (
        active_external_key
      ),
      UNIQUE KEY idx_mappings_one_mapped_per_canonical (active_internal_key),
      INDEX idx_mappings_entity (entity_id),
      INDEX idx_mappings_system (system_id),
      INDEX idx_mappings_lookup (entity_id, system_id, external_id),
      FOREIGN KEY (entity_id) REFERENCES entities(id),
      FOREIGN KEY (system_id) REFERENCES systems(id),
      CHECK (state IN (
        'UNMAPPED', 'PENDING_MANUAL_REVIEW', 'MAPPED', 'ARCHIVED'
      ))
    )
  `,
  `
    CREATE TABLE IF NOT EXISTS polling_runs (
      id VARCHAR(128) BINARY PRIMARY KEY,
      system_id VARCHAR(128) BINARY NOT NULL,
      entity_id VARCHAR(128) BINARY,
      started_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
      completed_at DATETIME(6),
      record_count INTEGER NOT NULL DEFAULT 0,
      error_message LONGTEXT,
      status VARCHAR(32) NOT NULL DEFAULT 'RUNNING',
      sync_run_id VARCHAR(128) BINARY,
      INDEX idx_polling_runs_system (system_id, started_at),
      INDEX idx_polling_runs_snapshot_identity (
        system_id, entity_id, sync_run_id, status
      ),
      FOREIGN KEY (system_id) REFERENCES systems(id),
      FOREIGN KEY (entity_id) REFERENCES entities(id),
      CHECK (status IN ('RUNNING', 'SUCCESS', 'PARTIAL', 'FAILED'))
    )
  `,
  `
    CREATE TABLE IF NOT EXISTS reconciliation_runs (
      id VARCHAR(128) BINARY PRIMARY KEY,
      source_system_id VARCHAR(128) BINARY NOT NULL,
      target_system_id VARCHAR(128) BINARY NOT NULL,
      entity_id VARCHAR(128) BINARY NOT NULL,
      started_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
      completed_at DATETIME(6),
      matched_count INTEGER NOT NULL DEFAULT 0,
      unmapped_count INTEGER NOT NULL DEFAULT 0,
      pending_manual_review_count INTEGER NOT NULL DEFAULT 0,
      status VARCHAR(32) NOT NULL DEFAULT 'RUNNING',
      policy_satisfied BOOLEAN,
      status_message LONGTEXT,
      INDEX idx_reconciliation_runs_entity (entity_id, started_at),
      FOREIGN KEY (source_system_id) REFERENCES systems(id),
      FOREIGN KEY (target_system_id) REFERENCES systems(id),
      FOREIGN KEY (entity_id) REFERENCES entities(id),
      CHECK (status IN ('RUNNING', 'SUCCESS', 'PARTIAL')),
      CHECK (
        policy_satisfied IN (0, 1) OR policy_satisfied IS NULL
      )
    )
  `,
  `
    CREATE TABLE IF NOT EXISTS sync_logs (
      id VARCHAR(128) BINARY PRIMARY KEY,
      system_id VARCHAR(128) BINARY NOT NULL,
      entity_id VARCHAR(128) BINARY NOT NULL,
      external_id VARCHAR(128) BINARY NOT NULL,
      identifier VARCHAR(255) BINARY,
      payload LONGTEXT,
      identity_projection LONGTEXT NOT NULL,
      transfer_projection LONGTEXT NOT NULL,
      source_representation LONGTEXT NOT NULL,
      observation_metadata LONGTEXT,
      sync_run_id VARCHAR(128) BINARY NOT NULL,
      polling_run_id VARCHAR(128) BINARY NOT NULL,
      reconciliation_state VARCHAR(32) NOT NULL DEFAULT 'UNMAPPED',
      reconciled_at DATETIME(6),
      created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
      source_version_kind VARCHAR(32),
      source_version VARCHAR(255) BINARY,
      UNIQUE KEY uq_sync_logs_snapshot (
        system_id, entity_id, external_id, sync_run_id
      ),
      UNIQUE KEY uq_sync_logs_polling_external (
        polling_run_id, external_id
      ),
      INDEX idx_sync_logs_run (sync_run_id),
      INDEX idx_sync_logs_polling_run (polling_run_id),
      INDEX idx_sync_logs_lookup (system_id, entity_id, external_id),
      FOREIGN KEY (system_id) REFERENCES systems(id),
      FOREIGN KEY (entity_id) REFERENCES entities(id),
      FOREIGN KEY (polling_run_id) REFERENCES polling_runs(id),
      CHECK (reconciliation_state IN (
        'UNMAPPED', 'PENDING_MANUAL_REVIEW', 'MAPPED'
      ))
    )
  `,
  `
    CREATE TABLE IF NOT EXISTS sync_schedules (
      process_name VARCHAR(128) BINARY PRIMARY KEY,
      source_system VARCHAR(128) BINARY NOT NULL,
      event_type VARCHAR(128) BINARY NOT NULL,
      bootstrap_policy VARCHAR(32) NOT NULL DEFAULT 'none',
      recurrence LONGTEXT NOT NULL,
      time_zone VARCHAR(64) NOT NULL,
      enabled BOOLEAN NOT NULL DEFAULT TRUE,
      next_due_at DATETIME(6) NOT NULL,
      last_occurrence_at DATETIME(6),
      active_run_id VARCHAR(128) BINARY,
      lease_owner VARCHAR(255) BINARY,
      lease_expires_at DATETIME(6),
      created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
      updated_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
      bootstrap_was_enabled BOOLEAN,
      revision INTEGER NOT NULL DEFAULT 0,
      INDEX idx_sync_schedules_due (enabled, next_due_at),
      CHECK (enabled IN (0, 1)),
      CHECK (revision >= 0),
      CHECK (bootstrap_policy IN ('none', 'required-once'))
    )
  `,
  `
    CREATE TABLE IF NOT EXISTS sync_runs (
      id VARCHAR(128) BINARY PRIMARY KEY,
      process_name VARCHAR(128) BINARY NOT NULL,
      scheduled_occurrence_at DATETIME(6) NOT NULL,
      trigger_id VARCHAR(128) BINARY NOT NULL UNIQUE,
      phase VARCHAR(32) NOT NULL DEFAULT 'PENDING_POLL',
      attempts INTEGER NOT NULL DEFAULT 0,
      lease_owner VARCHAR(255) BINARY,
      lease_expires_at DATETIME(6),
      error_message LONGTEXT,
      created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
      updated_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
      completed_at DATETIME(6),
      UNIQUE KEY uq_sync_runs_occurrence (
        process_name, scheduled_occurrence_at
      ),
      INDEX idx_sync_runs_active (
        process_name, completed_at, lease_expires_at
      ),
      FOREIGN KEY (process_name) REFERENCES sync_schedules(process_name),
      FOREIGN KEY (trigger_id) REFERENCES triggers(id)
    )
  `,
  `
    CREATE TABLE IF NOT EXISTS sync_bootstrap_runs (
      id VARCHAR(128) BINARY PRIMARY KEY,
      process_name VARCHAR(128) BINARY NOT NULL,
      source_system_id VARCHAR(128) BINARY NOT NULL,
      target_system_id VARCHAR(128) BINARY,
      entity_id VARCHAR(128) BINARY,
      sync_run_id VARCHAR(128) BINARY NOT NULL,
      schedule_was_enabled BOOLEAN,
      source_polling_run_id VARCHAR(128) BINARY,
      target_polling_run_id VARCHAR(128) BINARY,
      status VARCHAR(32) NOT NULL DEFAULT 'BOOTSTRAPPING',
      report LONGTEXT,
      error_message LONGTEXT,
      started_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
      completed_at DATETIME(6),
      activated_by VARCHAR(255),
      activation_reason LONGTEXT,
      activated_source_polling_run_id VARCHAR(128) BINARY,
      activated_target_polling_run_id VARCHAR(128) BINARY,
      maximum_snapshot_age_ms BIGINT,
      activated_at DATETIME(6),
      delivery_status VARCHAR(32) NOT NULL DEFAULT 'PENDING',
      delivery_error LONGTEXT,
      waiting_start_key VARCHAR(128) BINARY AS (
        CASE WHEN status = 'AWAITING_START' THEN process_name ELSE NULL END
      ) STORED,
      INDEX idx_sync_bootstrap_process (process_name, status, started_at),
      UNIQUE KEY idx_sync_bootstrap_waiting_start (waiting_start_key),
      CHECK (status IN (
        'AWAITING_START',
        'BOOTSTRAPPING',
        'AWAITING_REVIEW',
        'AWAITING_ACTIVATION',
        'SUCCESS',
        'FAILED'
      )),
      CHECK (
        schedule_was_enabled IS NULL
        OR schedule_was_enabled IN (0, 1)
      )
    )
  `,
  `
    CREATE TABLE IF NOT EXISTS sync_bootstrap_outcomes (
      bootstrap_run_id VARCHAR(128) BINARY NOT NULL,
      system_id VARCHAR(128) BINARY NOT NULL,
      external_id VARCHAR(128) BINARY NOT NULL,
      outcome VARCHAR(32) NOT NULL,
      reason LONGTEXT NOT NULL,
      candidate_ids LONGTEXT NOT NULL,
      evidence LONGTEXT NOT NULL,
      proposal LONGTEXT NOT NULL,
      PRIMARY KEY (bootstrap_run_id, system_id, external_id),
      FOREIGN KEY (bootstrap_run_id) REFERENCES sync_bootstrap_runs(id)
        ON DELETE CASCADE,
      CHECK (outcome IN (
        'AUTO_MATCH', 'PLANNED_CREATE', 'UNMANAGED',
        'PENDING_MANUAL_REVIEW'
      ))
    )
  `,
  `
    CREATE TABLE IF NOT EXISTS sync_bootstrap_review_cases (
      id VARCHAR(128) BINARY PRIMARY KEY,
      bootstrap_run_id VARCHAR(128) BINARY NOT NULL,
      system_id VARCHAR(128) BINARY NOT NULL,
      external_id VARCHAR(128) BINARY NOT NULL,
      reason LONGTEXT NOT NULL,
      candidate_ids LONGTEXT NOT NULL,
      state VARCHAR(32) NOT NULL DEFAULT 'OPEN',
      created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
      evidence LONGTEXT NOT NULL,
      proposal LONGTEXT NOT NULL,
      outcome VARCHAR(32),
      required_for_activation BOOLEAN NOT NULL DEFAULT TRUE,
      snapshot_status VARCHAR(32) NOT NULL DEFAULT 'CURRENT',
      decision VARCHAR(64),
      decision_reason LONGTEXT,
      reviewer VARCHAR(255),
      decided_at DATETIME(6),
      approved_source_polling_run_id VARCHAR(128) BINARY,
      approved_target_polling_run_id VARCHAR(128) BINARY,
      approval_valid BOOLEAN NOT NULL DEFAULT FALSE,
      updated_at DATETIME(6),
      UNIQUE KEY uq_bootstrap_review_record (
        bootstrap_run_id, system_id, external_id
      ),
      INDEX idx_sync_bootstrap_review_state (state, created_at),
      FOREIGN KEY (bootstrap_run_id) REFERENCES sync_bootstrap_runs(id)
        ON DELETE CASCADE,
      CHECK (state IN ('OPEN', 'RESOLVED'))
    )
  `,
  `
    CREATE TABLE IF NOT EXISTS desire_observations (
      id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
      entity_id VARCHAR(128) BINARY NOT NULL,
      internal_id VARCHAR(128) BINARY,
      source_system_id VARCHAR(128) BINARY NOT NULL,
      source_external_id VARCHAR(128) BINARY NOT NULL,
      target_system_id VARCHAR(128) BINARY NOT NULL,
      source_version_kind VARCHAR(32),
      source_version VARCHAR(255) BINARY,
      observed_at DATETIME(6) NOT NULL,
      complete_snapshot BOOLEAN NOT NULL,
      desired_signature VARCHAR(255) BINARY NOT NULL,
      generation INTEGER NOT NULL DEFAULT 1,
      updated_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
      UNIQUE KEY uq_desire_observation (
        entity_id, source_system_id, source_external_id, target_system_id
      ),
      INDEX idx_desire_observations_internal (
        entity_id, internal_id, target_system_id, generation
      ),
      CHECK (complete_snapshot IN (0, 1)),
      CHECK (
        (source_version_kind IS NULL AND source_version IS NULL)
        OR (
          source_version_kind IN ('timestamp', 'integer')
          AND source_version IS NOT NULL
        )
      )
    )
  `,
] as const;

const REQUIRED_COLUMNS: Readonly<Record<string, readonly string[]>> = {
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
    'id', 'source_system_id', 'target_system_id', 'entity_id',
    'started_at', 'completed_at', 'matched_count', 'unmapped_count',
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

const REQUIRED_INDEXES = [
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
] as const;

const REQUIRED_FOREIGN_KEYS = [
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
] as const;

export async function migrateMysqlAppSchemaInTransaction(
  database: AsyncEntityPersistenceDatabase,
): Promise<void> {
  for (const statement of MYSQL_APP_SCHEMA) {
    await database.execute(statement);
  }
  for (const version of MYSQL_SCHEMA_VERSIONS) {
    await database.execute(`
      INSERT INTO _schema_version (version)
      VALUES (?)
      ON CONFLICT(version) DO NOTHING
    `, [version]);
  }
  await validateMysqlAppSchema(database);
}

async function validateMysqlAppSchema(
  database: AsyncEntityPersistenceDatabase,
): Promise<void> {
  const requiredTables = Object.keys(REQUIRED_COLUMNS);
  const tables = await database.execute<{ table_name: string }>(`
    SELECT table_name
    FROM information_schema.tables
    WHERE table_schema = DATABASE()
      AND table_name IN (${requiredTables.map(() => '?').join(', ')})
  `, requiredTables);
  validateMissing(
    'tables',
    requiredTables,
    tables.rows.map(({ table_name }) => table_name),
  );

  const columns = (await database.execute<{
    table_name: string;
    column_name: string;
  }>(`
    SELECT table_name, column_name
    FROM information_schema.columns
    WHERE table_schema = DATABASE()
  `)).rows;
  for (const [table, expected] of Object.entries(REQUIRED_COLUMNS)) {
    validateMissing(
      `${table} columns`,
      expected,
      columns
        .filter(({ table_name }) => table_name === table)
        .map(({ column_name }) => column_name),
    );
  }

  const indexes = (await database.execute<{
    index_name: string;
  }>(`
    SELECT DISTINCT index_name
    FROM information_schema.statistics
    WHERE table_schema = DATABASE()
      AND index_name IN (${REQUIRED_INDEXES.map(() => '?').join(', ')})
  `, [...REQUIRED_INDEXES])).rows;
  validateMissing(
    'indexes',
    REQUIRED_INDEXES,
    indexes.map(({ index_name }) => index_name),
  );

  const foreignKeys = (await database.execute<{
    table_name: string;
    column_name: string;
    referenced_table_name: string;
  }>(`
    SELECT
      usage.table_name,
      usage.column_name,
      usage.referenced_table_name
    FROM information_schema.key_column_usage AS usage
    WHERE usage.table_schema = DATABASE()
      AND usage.referenced_table_name IS NOT NULL
  `)).rows;
  const missingForeignKeys = REQUIRED_FOREIGN_KEYS.filter(
    ([table, column, target]) =>
      !foreignKeys.some((key) =>
        key.table_name === table &&
        key.column_name === column &&
        key.referenced_table_name === target,
      ),
  );
  if (missingForeignKeys.length > 0) {
    throw new Error(
      'MySQL APP schema validation failed; missing foreign keys ' +
        missingForeignKeys.map((key) => key.join('.')).join(', '),
    );
  }

  const history = await database.execute<{ version: number }>(
    'SELECT version FROM _schema_version',
  );
  validateMissing(
    'migration history',
    MYSQL_SCHEMA_VERSIONS.map(String),
    history.rows.map(({ version }) => String(Number(version))),
  );
}

function validateMissing(
  scope: string,
  expected: readonly string[],
  actual: readonly string[],
): void {
  const values = new Set(actual);
  const missing = expected.filter((value) => !values.has(value));
  if (missing.length > 0) {
    throw new Error(
      `MySQL APP schema validation failed for ${scope}; missing ` +
        missing.join(', '),
    );
  }
}
