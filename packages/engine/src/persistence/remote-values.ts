// SPDX-License-Identifier: Apache-2.0
import type {
  AsyncEntityPersistenceDatabase,
} from './contracts/entity-persistence.js';
import type {
  PendingAction,
} from './app-persistence-contract.js';
import type {
  RemoteAppPersistenceLogActionContext,
} from './remote-app-persistence-execution-contract.js';

export function normalizeRemoteTimestamp(value: string | Date): string {
  if (value instanceof Date) return value.toISOString();
  const mysqlUtc = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})(?:\.(\d+))?$/u
    .exec(value);
  if (mysqlUtc === null) return value;
  const fraction = (mysqlUtc[3] ?? '').padEnd(3, '0').slice(0, 3);
  return `${mysqlUtc[1]}T${mysqlUtc[2]}.${fraction}Z`;
}

export function remoteLogActionDatabase(
  context: RemoteAppPersistenceLogActionContext,
): AsyncEntityPersistenceDatabase {
  return 'database' in context ? context.database : context;
}

export function normalizeRemotePendingAction(
  row: PendingAction & Record<string, unknown>,
): PendingAction {
  return {
    ...row,
    transformed_payload: stringifyRemoteJson(row.transformed_payload) ?? '',
    mapping_intent: stringifyRemoteJson(row.mapping_intent),
    delivery_response_payload:
      stringifyRemoteJson(row.delivery_response_payload),
    dependency_action_indexes:
      stringifyRemoteJson(row.dependency_action_indexes),
    delivery_next_attempt_at: row.delivery_next_attempt_at === null
      ? null
      : normalizeRemoteTimestamp(row.delivery_next_attempt_at),
  };
}

export function parseRemoteJsonObject(
  value: string | Record<string, unknown>,
): Record<string, unknown> {
  return typeof value === 'string'
    ? JSON.parse(value) as Record<string, unknown>
    : value;
}

export function stringifyRemoteJson(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return typeof value === 'string' ? value : JSON.stringify(value);
}
