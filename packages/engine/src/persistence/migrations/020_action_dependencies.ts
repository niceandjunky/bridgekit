// SPDX-License-Identifier: Apache-2.0
import type Database from 'better-sqlite3';

export function addActionDependencies(db: Database.Database): void {
  const columns = db.pragma('table_info(actions)') as Array<{
    name: string;
  }>;
  if (!columns.some(({ name }) => name === 'dependency_action_indexes')) {
    db.exec(`
      ALTER TABLE actions
      ADD COLUMN dependency_action_indexes JSON
    `);
  }
}
