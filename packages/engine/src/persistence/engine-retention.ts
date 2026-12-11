// SPDX-License-Identifier: Apache-2.0
import type {
  AppPersistence,
  AsyncAppPersistence,
  AsyncAppPersistenceTransaction,
} from './app-persistence-contract.js';

export interface EngineRetentionPolicy {
  readonly tarRetentionDays: number;
  readonly syncRetentionDays: number;
}

export interface EngineRetentionResult {
  readonly tarRecordsDeleted: number;
  readonly syncRecordsDeleted: number;
}

export interface SyncEngineRetention {
  cleanup(policy: EngineRetentionPolicy): EngineRetentionResult;
}

export interface AsyncEngineRetention {
  cleanup(policy: EngineRetentionPolicy): Promise<EngineRetentionResult>;
}

export interface SyncEngineRetentionAdapter {
  deleteExpiredRecords(retentionDays: number): number;
  deleteExpiredSyncRecords(retentionDays: number): number;
}

export interface AsyncEngineRetentionAdapter {
  deleteExpiredRecords(retentionDays: number): Promise<number>;
  deleteExpiredSyncRecords(retentionDays: number): Promise<number>;
}

const ENGINE_RETENTION_REGISTRATION = Symbol.for(
  '@niceandjunky/bridgekit/engine-retention-registration',
);

type EngineRetentionRegistration =
  | {
      readonly kind: 'sync';
      readonly adapter: SyncEngineRetentionAdapter;
    }
  | {
      readonly kind: 'async';
      readonly adapter: AsyncEngineRetentionAdapter;
    };

type EngineRetentionRegisteredHost = {
  [key: symbol]: EngineRetentionRegistration | undefined;
};

export function registerSyncEngineRetention(
  host: object,
  adapter: SyncEngineRetentionAdapter,
): SyncEngineRetention {
  registerEngineRetention(host, { kind: 'sync', adapter });
  return createSyncEngineRetention(adapter);
}

export function registerAsyncEngineRetention(
  host: object,
  adapter: AsyncEngineRetentionAdapter,
): AsyncEngineRetention {
  registerEngineRetention(host, { kind: 'async', adapter });
  return createAsyncEngineRetention(adapter);
}

export function getSyncEngineRetention(
  host: AppPersistence,
): SyncEngineRetention {
  const registration = getEngineRetentionRegistration(host);
  if (registration?.kind !== 'sync') {
    throw new Error('Synchronous Engine retention is not registered');
  }
  return createSyncEngineRetention(registration.adapter);
}

export function getAsyncEngineRetention(
  host: AsyncAppPersistence | AsyncAppPersistenceTransaction,
): AsyncEngineRetention {
  const registration = getEngineRetentionRegistration(host);
  if (registration?.kind !== 'async') {
    throw new Error('Asynchronous Engine retention is not registered');
  }
  return createAsyncEngineRetention(registration.adapter);
}

export function createSyncEngineRetention(
  adapter: SyncEngineRetentionAdapter,
): SyncEngineRetention {
  return {
    cleanup: (policy) => {
      const syncRecordsDeleted =
        adapter.deleteExpiredSyncRecords(policy.syncRetentionDays);
      const tarRecordsDeleted =
        adapter.deleteExpiredRecords(policy.tarRetentionDays);
      return { tarRecordsDeleted, syncRecordsDeleted };
    },
  };
}

export function createAsyncEngineRetention(
  adapter: AsyncEngineRetentionAdapter,
): AsyncEngineRetention {
  return {
    cleanup: async (policy) => {
      const syncRecordsDeleted =
        await adapter.deleteExpiredSyncRecords(policy.syncRetentionDays);
      const tarRecordsDeleted =
        await adapter.deleteExpiredRecords(policy.tarRetentionDays);
      return { tarRecordsDeleted, syncRecordsDeleted };
    },
  };
}

function registerEngineRetention(
  host: object,
  registration: EngineRetentionRegistration,
): void {
  Object.defineProperty(host, ENGINE_RETENTION_REGISTRATION, {
    configurable: true,
    value: registration,
  });
}

function getEngineRetentionRegistration(
  host: object,
): EngineRetentionRegistration | undefined {
  return (host as EngineRetentionRegisteredHost)[ENGINE_RETENTION_REGISTRATION];
}
