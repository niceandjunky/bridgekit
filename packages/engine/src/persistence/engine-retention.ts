// SPDX-License-Identifier: Apache-2.0
import type {
  AppPersistence,
  AsyncAppPersistence,
  AsyncAppPersistenceTransaction,
} from './app-persistence-contract.js';
import type {
  EngineSyncHistorySemantics,
} from './engine-sync-lifecycle.js';
import {
  classifyEngineSyncRunHistory,
  classifyEngineSyncSnapshotHistory,
  engineSyncHistoryFact,
} from './engine-sync-lifecycle.js';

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
  readonly cutoffAt: string;
}

export type EngineRetentionFlag = boolean | number | string | null;

export interface EngineTarRetentionCandidate extends Record<string, unknown> {
  readonly id: string;
  readonly expired: EngineRetentionFlag;
  readonly hasPendingDelivery: EngineRetentionFlag;
  readonly syncHistory: EngineSyncHistorySemantics;
}

export interface EngineSyncSnapshotRetentionCandidate
  extends Record<string, unknown> {
  readonly id: string;
  readonly expired: boolean;
  readonly hasNewerSuccessfulSnapshot: boolean;
  readonly isRunning?: boolean;
  readonly hasPendingDelivery?: boolean;
  readonly hasActiveRun?: boolean;
  readonly hasOpenReview?: boolean;
  readonly hasBootstrapEvidence?: boolean;
  readonly hasFailedBootstrap?: boolean;
  readonly hasActiveBootstrapReview?: boolean;
  readonly hasSuccessfulBootstrap?: boolean;
  readonly hasOpenBootstrapReview?: boolean;
  readonly hasActiveSchedule?: boolean;
  readonly hasDesiredProjectionReference?: boolean;
}

export interface EngineSyncRunRetentionCandidate extends Record<string, unknown> {
  readonly id: string;
  readonly expired: boolean;
  readonly hasActiveSchedule?: boolean;
  readonly hasSnapshot?: boolean;
  readonly hasPendingDelivery?: boolean;
  readonly hasBootstrapEvidence?: boolean;
  readonly hasFailedBootstrap?: boolean;
  readonly hasActiveBootstrapReview?: boolean;
  readonly hasSuccessfulBootstrap?: boolean;
}

export interface SyncEngineRetention {
  cleanupTar(policy: EngineRetentionPolicy): number;
  cleanupSync(policy: EngineRetentionPolicy): number;
  cleanup(policy: EngineRetentionPolicy): EngineRetentionResult;
}

export interface AsyncEngineRetention {
  cleanupTar(policy: EngineRetentionPolicy): Promise<number>;
  cleanupSync(policy: EngineRetentionPolicy): Promise<number>;
  cleanup(policy: EngineRetentionPolicy): Promise<EngineRetentionResult>;
}

export interface SyncEngineRetentionLegacyAdapter {
  deleteExpiredRecords(selection: EngineRetentionSelection): number;
  deleteExpiredSyncRecords(selection: EngineRetentionSelection): number;
}

export interface AsyncEngineRetentionLegacyAdapter {
  deleteExpiredRecords(selection: EngineRetentionSelection): Promise<number>;
  deleteExpiredSyncRecords(selection: EngineRetentionSelection): Promise<number>;
}

type EngineRetentionPersistenceMode = 'sync' | 'async';

type EngineRetentionPersistenceResult<
  Mode extends EngineRetentionPersistenceMode,
  Result,
> = Mode extends 'async' ? Result | Promise<Result> : Result;

export interface EngineRetentionTarTransactionEffects<
  Mode extends EngineRetentionPersistenceMode,
> {
  loadCandidates(
    selection: EngineRetentionSelection,
  ): EngineRetentionPersistenceResult<
    Mode,
    readonly EngineTarRetentionCandidate[]
  >;
  deleteResults(
    triggerIds: readonly string[],
  ): EngineRetentionPersistenceResult<Mode, number>;
  deleteDeliveryAttempts(
    triggerIds: readonly string[],
  ): EngineRetentionPersistenceResult<Mode, number>;
  deleteActions(
    triggerIds: readonly string[],
  ): EngineRetentionPersistenceResult<Mode, number>;
  deleteCompletedSyncRuns(
    triggerIds: readonly string[],
  ): EngineRetentionPersistenceResult<Mode, number>;
  deleteTriggers(
    triggerIds: readonly string[],
  ): EngineRetentionPersistenceResult<Mode, number>;
}

export interface EngineRetentionSyncTransactionEffects<
  Mode extends EngineRetentionPersistenceMode,
> {
  loadSnapshotCandidates(
    selection: EngineRetentionSelection,
  ): EngineRetentionPersistenceResult<
    Mode,
    readonly EngineSyncSnapshotRetentionCandidate[]
  >;
  deleteSnapshotLogs(
    pollingRunIds: readonly string[],
  ): EngineRetentionPersistenceResult<Mode, number>;
  deleteSnapshots(
    pollingRunIds: readonly string[],
  ): EngineRetentionPersistenceResult<Mode, number>;
  loadRunCandidates(
    selection: EngineRetentionSelection,
  ): EngineRetentionPersistenceResult<
    Mode,
    readonly EngineSyncRunRetentionCandidate[]
  >;
  deleteRuns(
    syncRunIds: readonly string[],
  ): EngineRetentionPersistenceResult<Mode, number>;
}

export interface EngineRetentionTarPersistenceEffects<
  Mode extends EngineRetentionPersistenceMode,
> {
  transaction<Result>(
    operation: (
      transaction: EngineRetentionTarTransactionEffects<Mode>,
    ) => EngineRetentionPersistenceResult<Mode, Result>,
  ): EngineRetentionPersistenceResult<Mode, Result>;
}

export interface EngineRetentionSyncPersistenceEffects<
  Mode extends EngineRetentionPersistenceMode,
> {
  transaction<Result>(
    operation: (
      transaction: EngineRetentionSyncTransactionEffects<Mode>,
    ) => EngineRetentionPersistenceResult<Mode, Result>,
  ): EngineRetentionPersistenceResult<Mode, Result>;
}

export interface SyncEngineRetentionPersistenceEffects {
  readonly mode: 'sync';
  readonly tar: EngineRetentionTarPersistenceEffects<'sync'>;
  readonly sync: EngineRetentionSyncPersistenceEffects<'sync'>;
}

export interface AsyncEngineRetentionPersistenceEffects {
  readonly mode: 'async';
  readonly tar: EngineRetentionTarPersistenceEffects<'async'>;
  readonly sync: EngineRetentionSyncPersistenceEffects<'async'>;
}

export type SyncEngineRetentionAdapter =
  | SyncEngineRetentionLegacyAdapter
  | {
      readonly effects:
        | SyncEngineRetentionPersistenceEffects
        | (() => SyncEngineRetentionPersistenceEffects);
    };

export type AsyncEngineRetentionAdapter =
  | AsyncEngineRetentionLegacyAdapter
  | {
      readonly effects:
        | AsyncEngineRetentionPersistenceEffects
        | (() => AsyncEngineRetentionPersistenceEffects);
    };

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
    cleanupTar: (policy) => {
      const selection = createEngineRetentionSelections(policy).tar;
      return assertSyncEngineRetentionResult(
        executeEngineRetentionTarCleanup(adapter, selection),
      );
    },
    cleanupSync: (policy) => {
      const selection = createEngineRetentionSelections(policy).sync;
      return assertSyncEngineRetentionResult(
        executeEngineRetentionSyncCleanup(adapter, selection),
      );
    },
    cleanup: (policy) => {
      const selections = createEngineRetentionSelections(policy);
      return assertSyncEngineRetentionResult(
        createEngineRetentionCleanupResult(adapter, selections),
      );
    },
  };
}

export function createAsyncEngineRetention(
  adapter: AsyncEngineRetentionAdapter,
): AsyncEngineRetention {
  return {
    cleanupTar: async (policy) => {
      const selection = createEngineRetentionSelections(policy).tar;
      return executeEngineRetentionTarCleanup(adapter, selection);
    },
    cleanupSync: async (policy) => {
      const selection = createEngineRetentionSelections(policy).sync;
      return executeEngineRetentionSyncCleanup(adapter, selection);
    },
    cleanup: async (policy) =>
      createEngineRetentionCleanupResult(
        adapter,
        createEngineRetentionSelections(policy),
      ),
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
      && !retentionCandidateSyncHistory(candidate).protected)
    .map(({ id }) => id);
}

export function selectEngineSyncSnapshotRetentionIds(
  candidates: readonly EngineRetentionCandidateRow[],
): string[] {
  return candidates
    .filter((candidate) =>
      retentionCandidateFlag(candidate, 'expired')
      && retentionCandidateFlag(candidate, 'hasNewerSuccessfulSnapshot')
      && !classifyEngineSyncSnapshotHistory(candidate).protected)
    .map(({ id }) => id);
}

export function selectEngineSyncRunRetentionIds(
  candidates: readonly EngineRetentionCandidateRow[],
): string[] {
  return candidates
    .filter((candidate) =>
      retentionCandidateFlag(candidate, 'expired')
      && !classifyEngineSyncRunHistory(candidate).protected)
    .map(({ id }) => id);
}

export function normalizeEngineSyncSnapshotRetentionCandidate(
  candidate: EngineRetentionCandidateRow,
): EngineSyncSnapshotRetentionCandidate {
  return {
    id: candidate.id,
    expired: engineSyncHistoryFact(candidate, 'expired'),
    hasNewerSuccessfulSnapshot: engineSyncHistoryFact(
      candidate,
      'hasNewerSuccessfulSnapshot',
    ),
    isRunning: engineSyncHistoryFact(candidate, 'isRunning'),
    hasPendingDelivery: engineSyncHistoryFact(
      candidate,
      'hasPendingDelivery',
    ),
    hasActiveRun: engineSyncHistoryFact(candidate, 'hasActiveRun'),
    hasOpenReview: engineSyncHistoryFact(candidate, 'hasOpenReview'),
    hasBootstrapEvidence: engineSyncHistoryFact(
      candidate,
      'hasBootstrapEvidence',
    ),
    hasFailedBootstrap: engineSyncHistoryFact(
      candidate,
      'hasFailedBootstrap',
    ),
    hasActiveBootstrapReview: engineSyncHistoryFact(
      candidate,
      'hasActiveBootstrapReview',
    ),
    hasSuccessfulBootstrap: engineSyncHistoryFact(
      candidate,
      'hasSuccessfulBootstrap',
    ),
    hasOpenBootstrapReview: engineSyncHistoryFact(
      candidate,
      'hasOpenBootstrapReview',
    ),
    hasActiveSchedule: engineSyncHistoryFact(
      candidate,
      'hasActiveSchedule',
    ),
    hasDesiredProjectionReference: engineSyncHistoryFact(
      candidate,
      'hasDesiredProjectionReference',
    ),
  };
}

export function normalizeEngineSyncRunRetentionCandidate(
  candidate: EngineRetentionCandidateRow,
): EngineSyncRunRetentionCandidate {
  return {
    id: candidate.id,
    expired: engineSyncHistoryFact(candidate, 'expired'),
    hasActiveSchedule: engineSyncHistoryFact(
      candidate,
      'hasActiveSchedule',
    ),
    hasSnapshot: engineSyncHistoryFact(candidate, 'hasSnapshot'),
    hasPendingDelivery: engineSyncHistoryFact(
      candidate,
      'hasPendingDelivery',
    ),
    hasBootstrapEvidence: engineSyncHistoryFact(
      candidate,
      'hasBootstrapEvidence',
    ),
    hasFailedBootstrap: engineSyncHistoryFact(
      candidate,
      'hasFailedBootstrap',
    ),
    hasActiveBootstrapReview: engineSyncHistoryFact(
      candidate,
      'hasActiveBootstrapReview',
    ),
    hasSuccessfulBootstrap: engineSyncHistoryFact(
      candidate,
      'hasSuccessfulBootstrap',
    ),
  };
}

function createEngineRetentionSelections(
  policy: EngineRetentionPolicy,
): {
  readonly tar: EngineRetentionSelection;
  readonly sync: EngineRetentionSelection;
} {
  const referenceTime = policy.referenceTime ?? new Date();
  return {
    tar: createEngineRetentionSelection(
      policy.tarRetentionDays,
      referenceTime,
    ),
    sync: createEngineRetentionSelection(
      policy.syncRetentionDays,
      referenceTime,
    ),
  };
}

function createEngineRetentionCleanupResult(
  adapter: SyncEngineRetentionAdapter | AsyncEngineRetentionAdapter,
  selections: {
    readonly tar: EngineRetentionSelection;
    readonly sync: EngineRetentionSelection;
  },
): EngineRetentionResult | Promise<EngineRetentionResult> {
  return mapMaybePromise(
    executeEngineRetentionSyncCleanup(adapter, selections.sync),
    (syncRecordsDeleted) => mapMaybePromise(
      executeEngineRetentionTarCleanup(adapter, selections.tar),
      (tarRecordsDeleted) => ({
        tarRecordsDeleted,
        syncRecordsDeleted,
      }),
    ),
  );
}

function executeEngineRetentionTarCleanup(
  adapter: SyncEngineRetentionAdapter | AsyncEngineRetentionAdapter,
  selection: EngineRetentionSelection,
): EngineRetentionDeletedCount {
  if (!('effects' in adapter)) {
    return adapter.deleteExpiredRecords(selection);
  }
  const effects = resolveEngineRetentionEffects(adapter.effects);
  if (effects.tar === undefined) {
    throw new Error('Engine retention TAR effects are not registered');
  }
  return effects.tar.transaction((transaction) =>
    mapMaybePromise(
      transaction.loadCandidates(selection),
      (candidates) => {
        const ids = selectEngineTarRetentionIds(candidates);
        if (ids.length === 0) return 0;
        return mapMaybePromise(
          transaction.deleteResults(ids),
          () => mapMaybePromise(
            transaction.deleteDeliveryAttempts(ids),
            () => mapMaybePromise(
              transaction.deleteActions(ids),
              () => mapMaybePromise(
                transaction.deleteCompletedSyncRuns(ids),
                () => transaction.deleteTriggers(ids),
              ),
            ),
          ),
        );
      },
    ),
  );
}

export function executeSyncEngineRetentionTarCleanup(
  effects: SyncEngineRetentionPersistenceEffects,
  selection: EngineRetentionSelection,
): number {
  return assertSyncEngineRetentionResult(
    executeEngineRetentionTarCleanup({ effects }, selection),
  );
}

export function executeAsyncEngineRetentionTarCleanup(
  effects: AsyncEngineRetentionPersistenceEffects,
  selection: EngineRetentionSelection,
): Promise<number> {
  return Promise.resolve(
    executeEngineRetentionTarCleanup({ effects }, selection),
  );
}

function executeEngineRetentionSyncCleanup(
  adapter: SyncEngineRetentionAdapter | AsyncEngineRetentionAdapter,
  selection: EngineRetentionSelection,
): EngineRetentionDeletedCount {
  if (!('effects' in adapter)) {
    return adapter.deleteExpiredSyncRecords(selection);
  }
  const effects = resolveEngineRetentionEffects(adapter.effects);
  if (effects.sync === undefined) {
    throw new Error('Engine retention Sync effects are not registered');
  }
  return effects.sync.transaction((transaction) =>
    mapMaybePromise(
      transaction.loadSnapshotCandidates(selection),
      (snapshotCandidates) => {
        const snapshotIds =
          selectEngineSyncSnapshotRetentionIds(snapshotCandidates);
        return mapMaybePromise(
          deleteEngineRetentionSnapshotLogs(transaction, snapshotIds),
          (deletedLogs) => mapMaybePromise(
            deleteEngineRetentionSnapshots(transaction, snapshotIds),
            (deletedSnapshots) => mapMaybePromise(
              transaction.loadRunCandidates(selection),
              (runCandidates) => {
                const runIds =
                  selectEngineSyncRunRetentionIds(runCandidates);
                return mapMaybePromise(
                  deleteEngineRetentionRuns(transaction, runIds),
                  (deletedRuns) =>
                    deletedLogs + deletedSnapshots + deletedRuns,
                );
              },
            ),
          ),
        );
      },
    ),
  );
}

export function executeSyncEngineRetentionSyncCleanup(
  effects: SyncEngineRetentionPersistenceEffects,
  selection: EngineRetentionSelection,
): number {
  return assertSyncEngineRetentionResult(
    executeEngineRetentionSyncCleanup({ effects }, selection),
  );
}

export function executeAsyncEngineRetentionSyncCleanup(
  effects: AsyncEngineRetentionPersistenceEffects,
  selection: EngineRetentionSelection,
): Promise<number> {
  return Promise.resolve(
    executeEngineRetentionSyncCleanup({ effects }, selection),
  );
}

function deleteEngineRetentionSnapshotLogs(
  transaction:
    | EngineRetentionSyncTransactionEffects<'sync'>
    | EngineRetentionSyncTransactionEffects<'async'>,
  pollingRunIds: readonly string[],
): EngineRetentionDeletedCount {
  return pollingRunIds.length === 0
    ? 0
    : transaction.deleteSnapshotLogs(pollingRunIds);
}

function deleteEngineRetentionSnapshots(
  transaction:
    | EngineRetentionSyncTransactionEffects<'sync'>
    | EngineRetentionSyncTransactionEffects<'async'>,
  pollingRunIds: readonly string[],
): EngineRetentionDeletedCount {
  return pollingRunIds.length === 0
    ? 0
    : transaction.deleteSnapshots(pollingRunIds);
}

function deleteEngineRetentionRuns(
  transaction:
    | EngineRetentionSyncTransactionEffects<'sync'>
    | EngineRetentionSyncTransactionEffects<'async'>,
  syncRunIds: readonly string[],
): EngineRetentionDeletedCount {
  return syncRunIds.length === 0
    ? 0
    : transaction.deleteRuns(syncRunIds);
}

function resolveEngineRetentionEffects<Effects>(
  effects: Effects | (() => Effects),
): Effects {
  return typeof effects === 'function' ? effects() : effects;
}

function assertSyncEngineRetentionResult<Result>(
  result: Result | Promise<Result>,
): Result {
  if (isPromiseLike(result)) {
    throw new Error('Synchronous Engine retention returned a Promise');
  }
  return result;
}

function retentionCandidateFlag(
  candidate: Record<string, unknown>,
  key: string,
): boolean {
  return retentionFlag(
    candidate[key] ?? candidate[key.toLowerCase()],
  );
}

function retentionCandidateSyncHistory(
  candidate: Record<string, unknown>,
): EngineSyncHistorySemantics {
  const history = candidate.syncHistory ?? candidate.synchistory;
  if (
    typeof history !== 'object'
    || history === null
    || !('protected' in history)
    || typeof history.protected !== 'boolean'
  ) {
    throw new Error(
      'Engine retention requires classified Sync history semantics',
    );
  }
  return history as EngineSyncHistorySemantics;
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
