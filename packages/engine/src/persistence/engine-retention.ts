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
  const cleanup = createEngineRetentionCleanup(adapter);
  return {
    cleanup: (policy) => {
      const result = cleanup(policy);
      if (result instanceof Promise) {
        throw new Error('Synchronous Engine retention returned a Promise');
      }
      return result;
    },
  };
}

export function createAsyncEngineRetention(
  adapter: AsyncEngineRetentionAdapter,
): AsyncEngineRetention {
  const cleanup = createEngineRetentionCleanup(adapter);
  return {
    cleanup: async (policy) => cleanup(policy),
  };
}

type EngineRetentionDeletedCount = number | Promise<number>;

function createEngineRetentionCleanup(
  adapter: {
    deleteExpiredRecords(
      retentionDays: number,
    ): EngineRetentionDeletedCount;
    deleteExpiredSyncRecords(
      retentionDays: number,
    ): EngineRetentionDeletedCount;
  },
): (
  policy: EngineRetentionPolicy,
) => EngineRetentionResult | Promise<EngineRetentionResult> {
  return (policy) =>
    mapMaybePromise(
      adapter.deleteExpiredSyncRecords(policy.syncRetentionDays),
      (syncRecordsDeleted) => mapMaybePromise(
        adapter.deleteExpiredRecords(policy.tarRetentionDays),
        (tarRecordsDeleted) => ({
          tarRecordsDeleted,
          syncRecordsDeleted,
        }),
      ),
    );
}

function mapMaybePromise<Value, Result>(
  value: Value | Promise<Value>,
  operation: (value: Value) => Result | Promise<Result>,
): Result | Promise<Result> {
  return isPromiseLike(value)
    ? Promise.resolve(value).then(operation)
    : operation(value);
}

function isPromiseLike<Value>(
  value: Value | Promise<Value>,
): value is Promise<Value> {
  return typeof value === 'object'
    && value !== null
    && typeof Reflect.get(value, 'then') === 'function';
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
