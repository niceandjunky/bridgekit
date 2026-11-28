// SPDX-License-Identifier: Apache-2.0
interface ProcessingMigrationDatabase {
  prepare(sql: string): {
    all(...parameters: unknown[]): unknown[];
  };
  exec(sql: string): unknown;
}

export function separateProcessingAndDelivery(
  db: ProcessingMigrationDatabase,
): void {
  addColumn(db, 'triggers', 'processing_attempts', 'INTEGER NOT NULL DEFAULT 0');
  addColumn(db, 'triggers', 'processing_error', 'TEXT');
  addColumn(db, 'actions', 'operation', 'TEXT');
  addColumn(db, 'actions', 'target_id', 'TEXT');
  addColumn(db, 'actions', 'mapping_intent', 'JSON');
  addColumn(db, 'actions', 'delivery_attempts', 'INTEGER NOT NULL DEFAULT 0');
  addColumn(db, 'actions', 'delivery_started_at', 'TIMESTAMP');
  addColumn(
    db,
    'actions',
    'delivery_phase',
    "TEXT NOT NULL DEFAULT 'DELIVERY'",
  );
  addColumn(db, 'actions', 'delivery_completed_at', 'TIMESTAMP');
  addColumn(db, 'actions', 'delivery_http_status', 'INTEGER');
  addColumn(db, 'actions', 'delivery_external_id', 'TEXT');
  addColumn(db, 'actions', 'delivery_response_payload', 'JSON');
  addColumn(db, 'actions', 'delivery_error', 'TEXT');
  db.exec(`
    UPDATE actions
    SET delivery_started_at = COALESCE(updated_at, created_at)
    WHERE status = 'PROCESSING' AND delivery_started_at IS NULL
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS action_delivery_attempts (
      id TEXT PRIMARY KEY,
      action_id TEXT NOT NULL,
      attempt_number INTEGER NOT NULL,
      phase TEXT NOT NULL,
      status TEXT NOT NULL,
      ambiguous INTEGER NOT NULL DEFAULT 0,
      http_status INTEGER,
      response_payload JSON,
      message TEXT,
      idempotency_key TEXT,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(action_id, attempt_number),
      FOREIGN KEY (action_id) REFERENCES actions(id)
    )
  `);
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_action_delivery_attempts_action
      ON action_delivery_attempts(action_id, attempt_number)
  `);
}

function addColumn(
  db: ProcessingMigrationDatabase,
  table: string,
  column: string,
  definition: string,
): void {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{
    name: string;
  }>;
  if (!columns.some(({ name }) => name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}
