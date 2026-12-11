// SPDX-License-Identifier: Apache-2.0
import type {
  AppPersistence,
  AsyncAppPersistence,
  AsyncAppPersistenceTransaction,
} from './app-persistence-contract.js';

export interface EngineRetentionPolicy {
  readonly tarRetentionDays: number;
  readonly syncRetentionDays: number;
  readonly referenceTime?: string | Date;
}

export interface EngineRetentionResult {
  readonly tarRecordsDeleted: number;
  readonly syncRecordsDeleted: number;
}

export interface EngineRetentionSelection {
  readonly retentionDays: number;
  readonly cutoffAt: string;
}

export type EngineRetentionFlag = boolean | number | string | null;

export interface EngineTarRetentionCandidate extends Record<string, unknown> {
  readonly id: string;
  readonly expired: EngineRetentionFlag;
  readonly hasPendingDelivery: EngineRetentionFlag;
  readonly hasActiveRun: EngineRetentionFlag;
  readonly hasProtectedSyncHistory: EngineRetentionFlag;
}

export interface EngineSyncSnapshotRetentionCandidate
  extends Record<string, unknown> {
  readonly id: string;
  readonly expired: EngineRetentionFlag;
  readonly isRunning: EngineRetentionFlag;
  readonly hasNewerSuccessfulSnapshot: EngineRetentionFlag;
  readonly hasPendingDelivery: EngineRetentionFlag;
  readonly hasActiveRun: EngineRetentionFlag;
  readonly hasOpenReview: EngineRetentionFlag;
  readonly hasBootstrapEvidence: EngineRetentionFlag;
  readonly hasOpenBootstrapReview: EngineRetentionFlag;
  readonly hasActiveSchedule: EngineRetentionFlag;
  readonly hasDesiredProjectionReference: EngineRetentionFlag;
}

export interface EngineSyncRunRetentionCandidate extends Record<string, unknown> {
  readonly id: string;
  readonly expired: EngineRetentionFlag;
  readonly hasActiveSchedule: EngineRetentionFlag;
  readonly hasSnapshot: EngineRetentionFlag;
  readonly hasPendingDelivery: EngineRetentionFlag;
  readonly hasBootstrapEvidence: EngineRetentionFlag;
}

export interface SyncEngineRetention {
  cleanup(policy: EngineRetentionPolicy): EngineRetentionResult;
}

export interface AsyncEngineRetention {
  cleanup(policy: EngineRetentionPolicy): Promise<EngineRetentionResult>;
}

export interface SyncEngineRetentionAdapter {
  deleteExpiredRecords(selection: EngineRetentionSelection): number;
  deleteExpiredSyncRecords(selection: EngineRetentionSelection): number;
}

export interface AsyncEngineRetentionAdapter {
  deleteExpiredRecords(selection: EngineRetentionSelection): Promise<number>;
  deleteExpiredSyncRecords(selection: EngineRetentionSelection): Promise<number>;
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

export function createEngineRetentionSelection(
  retentionDays: number,
  referenceTime: string | Date = new Date(),
): EngineRetentionSelection {
  const referenceTimestamp = new Date(referenceTime).getTime();
  if (!Number.isFinite(referenceTimestamp)) {
    throw new Error('Engine retention requires a valid reference time');
  }
  return {
    retentionDays,
    cutoffAt: new Date(
      referenceTimestamp - retentionDays * 24 * 60 * 60 * 1000,
    ).toISOString(),
  };
}

export function selectEngineTarRetentionIds(
  candidates: readonly EngineRetentionCandidateRow[],
): string[] {
  return candidates
    .filter((candidate) =>
      retentionCandidateFlag(candidate, 'expired')
      && !retentionCandidateFlag(candidate, 'hasPendingDelivery')
      && !retentionCandidateFlag(candidate, 'hasActiveRun')
      && !retentionCandidateFlag(candidate, 'hasProtectedSyncHistory'))
    .map(({ id }) => id);
}

export function selectEngineSyncSnapshotRetentionIds(
  candidates: readonly EngineRetentionCandidateRow[],
): string[] {
  return candidates
    .filter((candidate) =>
      retentionCandidateFlag(candidate, 'expired')
      && !retentionCandidateFlag(candidate, 'isRunning')
      && retentionCandidateFlag(candidate, 'hasNewerSuccessfulSnapshot')
      && !retentionCandidateFlag(candidate, 'hasPendingDelivery')
      && !retentionCandidateFlag(candidate, 'hasActiveRun')
      && !retentionCandidateFlag(candidate, 'hasOpenReview')
      && !retentionCandidateFlag(candidate, 'hasBootstrapEvidence')
      && !retentionCandidateFlag(candidate, 'hasOpenBootstrapReview')
      && !retentionCandidateFlag(candidate, 'hasActiveSchedule')
      && !retentionCandidateFlag(candidate, 'hasDesiredProjectionReference'))
    .map(({ id }) => id);
}

export function selectEngineSyncRunRetentionIds(
  candidates: readonly EngineRetentionCandidateRow[],
): string[] {
  return candidates
    .filter((candidate) =>
      retentionCandidateFlag(candidate, 'expired')
      && !retentionCandidateFlag(candidate, 'hasActiveSchedule')
      && !retentionCandidateFlag(candidate, 'hasSnapshot')
      && !retentionCandidateFlag(candidate, 'hasPendingDelivery')
      && !retentionCandidateFlag(candidate, 'hasBootstrapEvidence'))
    .map(({ id }) => id);
}

function createEngineRetentionCleanup(
  adapter: {
    deleteExpiredRecords(
      selection: EngineRetentionSelection,
    ): EngineRetentionDeletedCount;
    deleteExpiredSyncRecords(
      selection: EngineRetentionSelection,
    ): EngineRetentionDeletedCount;
  },
): (
  policy: EngineRetentionPolicy,
) => EngineRetentionResult | Promise<EngineRetentionResult> {
  return (policy) => {
    const referenceTime = policy.referenceTime ?? new Date();
    const tarSelection = createEngineRetentionSelection(
      policy.tarRetentionDays,
      referenceTime,
    );
    const syncSelection = createEngineRetentionSelection(
      policy.syncRetentionDays,
      referenceTime,
    );
    return mapMaybePromise(
      adapter.deleteExpiredSyncRecords(syncSelection),
      (syncRecordsDeleted) => mapMaybePromise(
        adapter.deleteExpiredRecords(tarSelection),
        (tarRecordsDeleted) => ({
          tarRecordsDeleted,
          syncRecordsDeleted,
        }),
      ),
    );
  };
}

function retentionCandidateFlag(
  candidate: Record<string, unknown>,
  key: string,
): boolean {
  return retentionFlag(
    candidate[key] ?? candidate[key.toLowerCase()],
  );
}

type EngineRetentionCandidateRow =
  & { readonly id: string }
  & Record<string, unknown>;

function retentionFlag(value: unknown): boolean {
  return value === true || value === 1 || value === '1';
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
