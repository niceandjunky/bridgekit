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
  const columns = db.prepare('PRAGMA table_info(actions)').all() as Array<{
    name: string;
  }>;
  if (!columns.some(({ name }) => name === 'delivery_next_attempt_at')) {
    db.exec(
      'ALTER TABLE actions ' +
        'ADD COLUMN delivery_next_attempt_at TIMESTAMP',
    );
  }
}
