// SPDX-License-Identifier: Apache-2.0
const tableColumns: Readonly<Record<string, readonly string[]>> = {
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
    'delivery_next_attempt_at',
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
    'created_at', 'retry_hint_ms', 'delay_source', 'next_attempt_at',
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
    'checkpoint', 'attempt_count', 'next_attempt_at', 'diagnostics',
    'record_count', 'error_message', 'status', 'sync_run_id',
  ],
  polling_pages: [
    'polling_run_id', 'page_index', 'checkpoint_before',
    'checkpoint_after', 'records', 'committed_at',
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
    'lease_expires_at', 'created_at', 'updated_at', 'bootstrap_was_enabled',
    'revision',
  ],
  sync_runs: [
    'id', 'process_name', 'scheduled_occurrence_at', 'trigger_id', 'phase',
    'attempts', 'lease_owner', 'lease_expires_at', 'error_message',
    'created_at', 'updated_at', 'completed_at',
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
    'source_version', 'observed_at', 'complete_snapshot', 'desired_signature',
    'generation', 'updated_at',
  ],
};

const indexNames = [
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
  'idx_polling_pages_run',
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

const foreignKeys = [
  ['actions', 'transaction_id', 'triggers'],
  ['results', 'transaction_id', 'triggers'],
  ['action_delivery_attempts', 'action_id', 'actions'],
  ['mappings', 'entity_id', 'entities'],
  ['mappings', 'system_id', 'systems'],
  ['polling_runs', 'system_id', 'systems'],
  ['polling_runs', 'entity_id', 'entities'],
  ['polling_pages', 'polling_run_id', 'polling_runs'],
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

export function postgresTables(): readonly string[] {
  return Object.keys(tableColumns);
}

export function postgresSessionRows(
  sql: unknown,
): Array<Record<string, unknown>> {
  const statement = String(sql);
  if (statement.includes('information_schema.tables')) {
    return postgresTables().map((table_name) => ({ table_name }));
  }
  if (statement.includes('information_schema.columns')) {
    return [
      { name: 'version' },
      ...Object.entries(tableColumns).flatMap(([table_name, names]) =>
        names.map((column_name) => ({ table_name, column_name })),
      ),
    ];
  }
  if (statement.includes('FROM pg_indexes')) {
    return indexNames.map((indexname) => ({ indexname }));
  }
  if (
    statement.includes('information_schema.referential_constraints') ||
    statement.includes('information_schema.key_column_usage')
  ) {
    return foreignKeys.map(
      ([table_name, column_name, foreign_table_name]) => ({
        table_name,
        column_name,
        foreign_table_name,
        referenced_table_name: foreign_table_name,
      }),
    );
  }
  if (statement.includes('SELECT version FROM _schema_version')) {
    if (statement.includes('WHERE version = ?')) return [];
    return [
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13,
      15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27,
    ].map((version) => ({ version }));
  }
  return [];
}

export function mysqlSessionRows(
  sql: unknown,
): Array<Record<string, unknown>> {
  const statement = String(sql);
  const tableInfo = statement.match(
    /AND table_name = '([A-Za-z_][A-Za-z0-9_]*)'/u,
  );
  if (
    statement.includes('column_name AS name') &&
    tableInfo?.[1] !== undefined
  ) {
    return (tableColumns[tableInfo[1]] ?? []).map((name) => ({
      name,
      type: name === 'created_at' ||
        name === 'updated_at' ||
        name === 'deleted_at'
        ? 'datetime'
        : 'varchar',
      notnull: 1,
      pk: name === 'id' ? 1 : 0,
    }));
  }
  if (
    statement.includes("column_name AS `from`") &&
    tableInfo?.[1] !== undefined
  ) {
    return foreignKeys
      .filter(([table_name]) => table_name === tableInfo[1])
      .map(([, column_name, foreign_table_name]) => ({
        from: column_name,
        table: foreign_table_name,
        to: 'id',
      }));
  }
  if (statement.includes('information_schema.tables')) {
    return postgresTables().map((table_name) => ({ table_name }));
  }
  if (statement.includes('information_schema.columns')) {
    return Object.entries(tableColumns).flatMap(([table_name, names]) =>
      names.map((column_name) => ({ table_name, column_name })),
    );
  }
  if (statement.includes('information_schema.statistics')) {
    return indexNames.map((index_name) => ({ index_name }));
  }
  if (statement.includes('information_schema.key_column_usage')) {
    return foreignKeys.map(
      ([table_name, column_name, foreign_table_name]) => ({
        table_name,
        column_name,
        referenced_table_name: foreign_table_name,
      }),
    );
  }
  if (statement.includes('SELECT version FROM _schema_version')) {
    if (statement.includes('WHERE version = ?')) return [];
    return [
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13,
      15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27,
    ].map((version) => ({ version }));
  }
  if (statement.includes('GET_LOCK')) {
    return [{ acquired: 1 }];
  }
  return [];
}
