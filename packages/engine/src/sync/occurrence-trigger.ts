// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';

export interface OccurrenceTriggerIdentity {
  readonly id: string;
}

export interface OccurrenceTriggerDefinition {
  readonly sourceSystem: string;
  readonly eventType: string;
  readonly sourceId: string;
  readonly rawPayload: unknown;
}

export interface SyncOccurrenceTriggerPersistence {
  find(
    sourceSystem: string,
    sourceId: string,
  ): OccurrenceTriggerIdentity | undefined;
  insert(
    trigger: OccurrenceTriggerIdentity & OccurrenceTriggerDefinition & {
      readonly idempotencyKey: string;
    },
  ): void;
}

export interface AsyncOccurrenceTriggerPersistence {
  find(
    sourceSystem: string,
    sourceId: string,
  ): Promise<OccurrenceTriggerIdentity | undefined>;
  insert(
    trigger: OccurrenceTriggerIdentity & OccurrenceTriggerDefinition & {
      readonly idempotencyKey: string;
    },
  ): Promise<void>;
}

export function ensureSyncOccurrenceTrigger(
  persistence: SyncOccurrenceTriggerPersistence,
  definition: OccurrenceTriggerDefinition,
): OccurrenceTriggerIdentity {
  const existing = persistence.find(
    definition.sourceSystem,
    definition.sourceId,
  );
  if (existing !== undefined) return existing;
  return insertOccurrenceTrigger(persistence, definition);
}

export async function ensureAsyncOccurrenceTrigger(
  persistence: AsyncOccurrenceTriggerPersistence,
  definition: OccurrenceTriggerDefinition,
): Promise<OccurrenceTriggerIdentity> {
  const existing = await persistence.find(
    definition.sourceSystem,
    definition.sourceId,
  );
  if (existing !== undefined) return existing;
  return insertOccurrenceTrigger(persistence, definition);
}

function insertOccurrenceTrigger(
  persistence: SyncOccurrenceTriggerPersistence,
  definition: OccurrenceTriggerDefinition,
): OccurrenceTriggerIdentity;
function insertOccurrenceTrigger(
  persistence: AsyncOccurrenceTriggerPersistence,
  definition: OccurrenceTriggerDefinition,
): Promise<OccurrenceTriggerIdentity>;
function insertOccurrenceTrigger(
  persistence:
    | SyncOccurrenceTriggerPersistence
    | AsyncOccurrenceTriggerPersistence,
  definition: OccurrenceTriggerDefinition,
): OccurrenceTriggerIdentity | Promise<OccurrenceTriggerIdentity> {
  const id = randomUUID();
  const inserted = persistence.insert({
    id,
    ...definition,
    idempotencyKey: `${id}#trigger`,
  });
  if (inserted !== undefined) {
    return inserted.then(() => ({ id }));
  }
  return { id };
}
