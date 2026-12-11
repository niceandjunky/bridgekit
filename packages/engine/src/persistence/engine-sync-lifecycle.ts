// SPDX-License-Identifier: Apache-2.0
import type {
  SyncPersistenceModule,
} from '../contracts/sync-persistence.js';
import type {
  AppPersistence,
  AsyncAppPersistence,
  AsyncAppPersistenceTransaction,
  AsyncPersistenceModule,
} from './app-persistence-contract.js';

const SYNC_SCHEDULE_POLICY_METHODS = [
  'inspectSyncSchedule',
  'enableSyncSchedule',
  'disableSyncSchedule',
  'updateSyncScheduleRecurrence',
  'requestManualSyncRun',
] as const;

const SYNC_BOOTSTRAP_LIFECYCLE_METHODS = [
  'inspectBootstrap',
  'beginBootstrap',
  'startBootstrap',
  'completeBootstrap',
  'failBootstrap',
  'activateBootstrap',
  'refreshBootstrap',
  'reviewBootstrapPairing',
  'classifyBootstrapTargetOnly',
  'acceptBootstrapProposals',
] as const;

const SYNC_OCCURRENCE_LIFECYCLE_METHODS = [
  'acquirePolling',
  'applyReconciliationContribution',
  'applyProcessContribution',
  'applyFinalizationContribution',
  'observeDesire',
  'completeTriggerProcessing',
] as const;

const SYNC_EVIDENCE_POLICY_METHODS = [
  'getSyncProcessContributionEvidence',
  'getReconciliationContributionEvidence',
] as const;

const ENGINE_SYNC_LIFECYCLE_METHODS = [
  ...SYNC_SCHEDULE_POLICY_METHODS,
  ...SYNC_BOOTSTRAP_LIFECYCLE_METHODS,
  ...SYNC_OCCURRENCE_LIFECYCLE_METHODS,
  ...SYNC_EVIDENCE_POLICY_METHODS,
] as const satisfies readonly (keyof SyncPersistenceModule)[];

type EngineSyncLifecycleMethod =
  typeof ENGINE_SYNC_LIFECYCLE_METHODS[number];

export type EngineSyncSchedulePolicy =
  Pick<
    SyncPersistenceModule,
    typeof SYNC_SCHEDULE_POLICY_METHODS[number]
  >;

export type EngineSyncBootstrapLifecycle =
  Pick<
    SyncPersistenceModule,
    typeof SYNC_BOOTSTRAP_LIFECYCLE_METHODS[number]
  >;

export type EngineSyncOccurrenceLifecycle =
  Pick<
    SyncPersistenceModule,
    typeof SYNC_OCCURRENCE_LIFECYCLE_METHODS[number]
  >;

export type EngineSyncEvidencePolicy =
  Pick<
    SyncPersistenceModule,
    typeof SYNC_EVIDENCE_POLICY_METHODS[number]
  >;

export type SyncEngineSyncLifecycle =
  EngineSyncSchedulePolicy
  & EngineSyncBootstrapLifecycle
  & EngineSyncOccurrenceLifecycle
  & EngineSyncEvidencePolicy;

export type AsyncEngineSyncLifecycle =
  AsyncPersistenceModule<SyncEngineSyncLifecycle>;

export interface SyncEngineSyncLifecycleAdapter {
  module(): SyncPersistenceModule;
}

export interface AsyncEngineSyncLifecycleAdapter {
  module(): AsyncPersistenceModule<SyncPersistenceModule>;
}

const ENGINE_SYNC_LIFECYCLE_REGISTRATION = Symbol.for(
  '@niceandjunky/bridgekit/engine-sync-lifecycle-registration',
);

type EngineSyncLifecycleRegistration =
  | {
      readonly kind: 'sync';
      readonly adapter: SyncEngineSyncLifecycleAdapter;
    }
  | {
      readonly kind: 'async';
      readonly adapter: AsyncEngineSyncLifecycleAdapter;
    };

type EngineSyncLifecycleRegisteredHost = {
  [key: symbol]: EngineSyncLifecycleRegistration | undefined;
};

export function registerSyncEngineSyncLifecycle(
  host: object,
  adapter: SyncEngineSyncLifecycleAdapter,
): void {
  registerEngineSyncLifecycle(host, { kind: 'sync', adapter });
}

export function registerAsyncEngineSyncLifecycle(
  host: object,
  adapter: AsyncEngineSyncLifecycleAdapter,
): void {
  registerEngineSyncLifecycle(host, { kind: 'async', adapter });
}

export function getSyncEngineSyncLifecycle(
  host: AppPersistence,
): SyncEngineSyncLifecycle {
  const registration = getEngineSyncLifecycleRegistration(host);
  if (registration?.kind !== 'sync') {
    throw new Error('Synchronous Engine Sync lifecycle is not registered');
  }
  return createSyncEngineSyncLifecycle(registration.adapter);
}

export function getAsyncEngineSyncLifecycle(
  host: AsyncAppPersistence | AsyncAppPersistenceTransaction,
): AsyncEngineSyncLifecycle {
  const registration = getEngineSyncLifecycleRegistration(host);
  if (registration?.kind !== 'async') {
    throw new Error('Asynchronous Engine Sync lifecycle is not registered');
  }
  return createAsyncEngineSyncLifecycle(registration.adapter);
}

export function createSyncEngineSyncLifecycle(
  adapter: SyncEngineSyncLifecycleAdapter,
): SyncEngineSyncLifecycle {
  return selectEngineSyncLifecycleMethods(adapter.module());
}

export function createAsyncEngineSyncLifecycle(
  adapter: AsyncEngineSyncLifecycleAdapter,
): AsyncEngineSyncLifecycle {
  return selectEngineSyncLifecycleMethods(adapter.module());
}

function selectEngineSyncLifecycleMethods<
  Module extends Pick<SyncPersistenceModule, EngineSyncLifecycleMethod>
    | Pick<
      AsyncPersistenceModule<SyncPersistenceModule>,
      EngineSyncLifecycleMethod
    >,
>(module: Module): Pick<Module, EngineSyncLifecycleMethod> {
  return Object.fromEntries(
    ENGINE_SYNC_LIFECYCLE_METHODS.map((method) => {
      const operation = module[method];
      if (typeof operation !== 'function') {
        throw new Error(
          `Engine Sync lifecycle operation ${method} is not registered`,
        );
      }
      return [method, operation.bind(module)];
    }),
  ) as Pick<Module, EngineSyncLifecycleMethod>;
}

function registerEngineSyncLifecycle(
  host: object,
  registration: EngineSyncLifecycleRegistration,
): void {
  Object.defineProperty(host, ENGINE_SYNC_LIFECYCLE_REGISTRATION, {
    configurable: true,
    value: registration,
  });
}

function getEngineSyncLifecycleRegistration(
  host: object,
): EngineSyncLifecycleRegistration | undefined {
  return (host as EngineSyncLifecycleRegisteredHost)[
    ENGINE_SYNC_LIFECYCLE_REGISTRATION
  ];
}
