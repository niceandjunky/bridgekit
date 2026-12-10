// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';
import type {
  RemoteAppPersistenceDialect,
  RemoteAppPersistenceExecution,
} from './remote-app-persistence-execution.js';

export function createMysqlAppPersistenceExecution(
  dialect: Exclude<RemoteAppPersistenceDialect, 'postgres'>,
): RemoteAppPersistenceExecution {
  return {
    dialect,
    async logAction(database, action) {
      const idempotencyKey =
        `${action.transactionId}#${action.actionIndex}#action`;
      const id = randomUUID();
      await database.execute(`
        INSERT INTO actions (
          id, transaction_id, action_index, target_system,
          transformed_payload, status, idempotency_key, operation,
          target_id, mapping_intent, dependency_action_indexes
        ) VALUES (?, ?, ?, ?, ?, 'PENDING', ?, ?, ?, ?, ?)
        ON DUPLICATE KEY UPDATE
          target_system = VALUES(target_system),
          transformed_payload = VALUES(transformed_payload),
          status = VALUES(status),
          idempotency_key = VALUES(idempotency_key),
          operation = VALUES(operation),
          target_id = VALUES(target_id),
          mapping_intent = VALUES(mapping_intent),
          dependency_action_indexes = VALUES(dependency_action_indexes),
          updated_at = CURRENT_TIMESTAMP
      `, [
        id,
        action.transactionId,
        action.actionIndex,
        action.targetSystem,
        stringifyJson(action.transformedPayload),
        idempotencyKey,
        action.operation ?? null,
        action.targetId ?? null,
        stringifyJson(action.mappingIntent),
        stringifyJson(action.dependencyActionIndexes),
      ]);
      return (await database.execute<{ id: string }>(`
        SELECT id
        FROM actions
        WHERE transaction_id = ? AND action_index = ?
      `, [action.transactionId, action.actionIndex])).rows[0]?.id ?? id;
    },
  };
}

function stringifyJson(value: unknown): string | null {
  return value === null || value === undefined ? null : JSON.stringify(value);
}
