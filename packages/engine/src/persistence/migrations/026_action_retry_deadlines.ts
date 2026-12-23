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
