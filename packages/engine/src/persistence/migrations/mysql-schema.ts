// SPDX-License-Identifier: Apache-2.0
import type {
  AsyncEntityPersistenceDatabase,
} from '../contracts/entity-persistence.js';
import {
  APP_SCHEMA_COLUMNS,
  APP_SCHEMA_FOREIGN_KEYS,
  APP_SCHEMA_INDEXES,
  APP_SCHEMA_VERSIONS,
} from './app-schema-contract.js';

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
      delivery_next_attempt_at DATETIME(6),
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
      retry_hint_ms INTEGER,
      delay_source VARCHAR(32),
      next_attempt_at DATETIME(6),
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
      checkpoint JSON,
      attempt_count INTEGER NOT NULL DEFAULT 0,
      next_attempt_at DATETIME(6),
      diagnostics JSON,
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
    CREATE TABLE IF NOT EXISTS polling_pages (
      polling_run_id VARCHAR(128) BINARY NOT NULL,
      page_index INTEGER NOT NULL,
      checkpoint_before JSON,
      checkpoint_after JSON,
      records JSON NOT NULL,
      committed_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
      PRIMARY KEY (polling_run_id, page_index),
      INDEX idx_polling_pages_run (polling_run_id),
      FOREIGN KEY (polling_run_id) REFERENCES polling_runs(id)
        ON DELETE CASCADE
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

export async function migrateMysqlAppSchemaInTransaction(
  database: AsyncEntityPersistenceDatabase,
): Promise<void> {
  for (const statement of MYSQL_APP_SCHEMA) {
    await database.execute(statement);
  }
  const retryDeadlineColumns = await database.execute<{ column_name: string }>(`
    SELECT column_name AS column_name
    FROM information_schema.columns
    WHERE table_schema = DATABASE()
      AND table_name = 'actions'
      AND column_name = 'delivery_next_attempt_at'
  `);
  if (retryDeadlineColumns.rows.length === 0) {
    await database.execute(`
      ALTER TABLE actions
      ADD COLUMN delivery_next_attempt_at DATETIME(6)
    `);
  }
  const retryMetadataColumns = await database.execute<{ column_name: string }>(`
    SELECT column_name AS column_name
    FROM information_schema.columns
    WHERE table_schema = DATABASE()
      AND table_name = 'action_delivery_attempts'
      AND column_name IN (?, ?, ?)
  `, ['retry_hint_ms', 'delay_source', 'next_attempt_at']);
  const retryMetadata = new Set(
    retryMetadataColumns.rows.map(({ column_name }) => column_name),
  );
  if (!retryMetadata.has('retry_hint_ms')) {
    await database.execute(
      'ALTER TABLE action_delivery_attempts ADD COLUMN retry_hint_ms INTEGER',
    );
  }
  if (!retryMetadata.has('delay_source')) {
    await database.execute(
      'ALTER TABLE action_delivery_attempts ' +
        'ADD COLUMN delay_source VARCHAR(32)',
    );
  }
  if (!retryMetadata.has('next_attempt_at')) {
    await database.execute(
      'ALTER TABLE action_delivery_attempts ' +
        'ADD COLUMN next_attempt_at DATETIME(6)',
    );
  }
  const triggerSourceIndex = await database.execute<{ index_name: string }>(`
    SELECT index_name AS index_name
    FROM information_schema.statistics
    WHERE table_schema = DATABASE()
      AND table_name = 'triggers'
      AND index_name = 'uq_triggers_source'
  `);
  if (triggerSourceIndex.rows.length > 0) {
    await database.execute(
      'ALTER TABLE triggers DROP INDEX uq_triggers_source',
    );
  }
  for (const version of APP_SCHEMA_VERSIONS) {
    await database.execute(`
      INSERT INTO _schema_version (version)
      VALUES (?)
      ON DUPLICATE KEY UPDATE version = VALUES(version)
    `, [version]);
  }
  await validateMysqlAppSchema(database);
}

async function validateMysqlAppSchema(
  database: AsyncEntityPersistenceDatabase,
): Promise<void> {
  const requiredTables = Object.keys(APP_SCHEMA_COLUMNS);
  const tables = await database.execute<{ table_name: string }>(`
    SELECT table_name AS table_name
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
    SELECT table_name AS table_name, column_name AS column_name
    FROM information_schema.columns
    WHERE table_schema = DATABASE()
  `)).rows;
  for (const [table, expected] of Object.entries(APP_SCHEMA_COLUMNS)) {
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
    SELECT DISTINCT index_name AS index_name
    FROM information_schema.statistics
    WHERE table_schema = DATABASE()
      AND index_name IN (${APP_SCHEMA_INDEXES.map(() => '?').join(', ')})
  `, [...APP_SCHEMA_INDEXES])).rows;
  validateMissing(
    'indexes',
    APP_SCHEMA_INDEXES,
    indexes.map(({ index_name }) => index_name),
  );

  const foreignKeys = (await database.execute<{
    table_name: string;
    column_name: string;
    referenced_table_name: string;
  }>(`
    SELECT
      key_usage.table_name AS table_name,
      key_usage.column_name AS column_name,
      key_usage.referenced_table_name AS referenced_table_name
    FROM information_schema.key_column_usage AS key_usage
    WHERE key_usage.table_schema = DATABASE()
      AND key_usage.referenced_table_name IS NOT NULL
  `)).rows;
  const missingForeignKeys = APP_SCHEMA_FOREIGN_KEYS.filter(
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
    APP_SCHEMA_VERSIONS.map(String),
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
