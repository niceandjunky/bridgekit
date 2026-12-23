// SPDX-License-Identifier: Apache-2.0
interface RetryDeadlineMigrationDatabase {
  prepare(sql: string): {
    all(...parameters: unknown[]): unknown[];
  };
  exec(sql: string): unknown;
}

export function addActionRetryDeadlines(
  db: RetryDeadlineMigrationDatabase,
): void {
  addColumn(
    db,
    'actions',
    'delivery_next_attempt_at',
    'TIMESTAMP',
  );
  addColumn(
    db,
    'action_delivery_attempts',
    'retry_hint_ms',
    'INTEGER',
  );
  addColumn(
    db,
    'action_delivery_attempts',
    'delay_source',
    'TEXT',
  );
  addColumn(
    db,
    'action_delivery_attempts',
    'next_attempt_at',
    'TIMESTAMP',
  );
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_polling_pages_run
      ON polling_pages(polling_run_id)
  `);
}

function addColumn(
  db: RetryDeadlineMigrationDatabase,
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
