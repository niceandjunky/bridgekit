// SPDX-License-Identifier: Apache-2.0
import type {
  AsyncEntityPersistenceDatabase,
} from '../contracts/entity-persistence.js';

export type RemoteTarRetentionDeleteOperation =
  | 'results'
  | 'delivery-attempts'
  | 'actions'
  | 'completed-sync-runs'
  | 'triggers';

type Execute = <Row extends Record<string, unknown>>(
  database: AsyncEntityPersistenceDatabase,
  sql: string,
  parameters?: readonly unknown[],
) => Promise<{ rows: Row[]; affectedRows: number }>;

export async function deleteRemoteTarRetentionRows(
  ids: readonly string[],
  database: AsyncEntityPersistenceDatabase,
  operation: RemoteTarRetentionDeleteOperation,
  placeholders: (ids: readonly string[]) => string,
  execute: Execute,
): Promise<number> {
  let deleted = 0;
  for (let offset = 0; offset < ids.length; offset += 500) {
    const batch = ids.slice(offset, offset + 500);
    const parameters = placeholders(batch);
    let sql: string;
    if (operation === 'results') {
      sql = `
        DELETE FROM results
        WHERE transaction_id IN (${parameters})
      `;
    } else if (operation === 'delivery-attempts') {
      sql = `
        DELETE FROM action_delivery_attempts
        WHERE action_id IN (
          SELECT id
          FROM actions
          WHERE transaction_id IN (${parameters})
        )
      `;
    } else if (operation === 'actions') {
      sql = `
        DELETE FROM actions
        WHERE transaction_id IN (${parameters})
      `;
    } else if (operation === 'completed-sync-runs') {
      sql = `
        DELETE FROM sync_runs
        WHERE trigger_id IN (${parameters})
          AND completed_at IS NOT NULL
      `;
    } else {
      sql = `
        DELETE FROM triggers
        WHERE id IN (${parameters})
      `;
    }
    deleted += (await execute(database, sql, batch)).affectedRows;
  }
  return deleted;
}
