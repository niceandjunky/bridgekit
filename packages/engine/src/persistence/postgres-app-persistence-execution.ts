// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';
import type {
  RemoteAppPersistenceExecution,
  RemoteAppPersistenceLogAction,
} from './remote-app-persistence-execution.js';

export function createPostgresAppPersistenceExecution(
): RemoteAppPersistenceExecution {
  return {
    dialect: 'postgres',
    async logAction(database, action) {
      const idempotencyKey =
        `${action.transactionId}#${action.actionIndex}#action`;
      const row = (await database.execute<{ id: string }>(`
        INSERT INTO actions (
          id, transaction_id, action_index, target_system,
          transformed_payload, status, idempotency_key, operation,
          target_id, mapping_intent, dependency_action_indexes
        ) VALUES (
          $1, $2, $3, $4, $5, 'PENDING', $6, $7, $8, $9, $10
        )
        ON CONFLICT(transaction_id, action_index) DO UPDATE SET
          target_system = EXCLUDED.target_system,
          transformed_payload = EXCLUDED.transformed_payload,
          status = EXCLUDED.status,
          idempotency_key = EXCLUDED.idempotency_key,
          operation = EXCLUDED.operation,
          target_id = EXCLUDED.target_id,
          mapping_intent = EXCLUDED.mapping_intent,
          dependency_action_indexes = EXCLUDED.dependency_action_indexes,
          updated_at = CURRENT_TIMESTAMP
        RETURNING id
      `, postgresLogActionParameters(action, idempotencyKey))).rows[0];
      if (row === undefined) {
        throw new Error(`Action ${idempotencyKey} was not returned`);
      }
      return row.id;
    },
  };
}

function postgresLogActionParameters(
  action: RemoteAppPersistenceLogAction,
  idempotencyKey: string,
): readonly unknown[] {
  return [
    randomUUID(),
    action.transactionId,
    action.actionIndex,
    action.targetSystem,
    stringifyJson(action.transformedPayload),
    idempotencyKey,
    action.operation ?? null,
    action.targetId ?? null,
    stringifyJson(action.mappingIntent),
    stringifyJson(action.dependencyActionIndexes),
  ];
}

function stringifyJson(value: unknown): string | null {
  return value === null || value === undefined ? null : JSON.stringify(value);
}
