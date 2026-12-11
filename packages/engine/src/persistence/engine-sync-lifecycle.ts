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

type SyncSchedulePolicyMethod =
  | 'inspectSyncSchedule'
  | 'enableSyncSchedule'
  | 'disableSyncSchedule'
  | 'updateSyncScheduleRecurrence'
  | 'requestManualSyncRun';

type SyncBootstrapLifecycleMethod =
  | 'inspectBootstrap'
  | 'beginBootstrap'
  | 'startBootstrap'
  | 'completeBootstrap'
  | 'failBootstrap'
  | 'activateBootstrap'
  | 'refreshBootstrap'
  | 'reviewBootstrapPairing'
  | 'classifyBootstrapTargetOnly'
  | 'acceptBootstrapProposals';

type SyncOccurrenceLifecycleMethod =
  | 'acquirePolling'
  | 'applyReconciliationContribution'
  | 'applyProcessContribution'
  | 'applyFinalizationContribution'
  | 'observeDesire'
  | 'completeTriggerProcessing';

type SyncEvidencePolicyMethod =
  | 'getSyncProcessContributionEvidence'
  | 'getReconciliationContributionEvidence';

export type EngineSyncSchedulePolicy =
  Pick<SyncPersistenceModule, SyncSchedulePolicyMethod>;

export type EngineSyncBootstrapLifecycle =
  Pick<SyncPersistenceModule, SyncBootstrapLifecycleMethod>;

export type EngineSyncOccurrenceLifecycle =
  Pick<SyncPersistenceModule, SyncOccurrenceLifecycleMethod>;

export type EngineSyncEvidencePolicy =
  Pick<SyncPersistenceModule, SyncEvidencePolicyMethod>;

export interface SyncEngineSyncLifecycle {
  readonly schedule: EngineSyncSchedulePolicy;
  readonly bootstrap: EngineSyncBootstrapLifecycle;
  readonly occurrence: EngineSyncOccurrenceLifecycle;
  readonly evidence: EngineSyncEvidencePolicy;
}

export interface AsyncEngineSyncLifecycle {
  readonly schedule: AsyncPersistenceModule<EngineSyncSchedulePolicy>;
  readonly bootstrap: AsyncPersistenceModule<EngineSyncBootstrapLifecycle>;
  readonly occurrence: AsyncPersistenceModule<EngineSyncOccurrenceLifecycle>;
  readonly evidence: AsyncPersistenceModule<EngineSyncEvidencePolicy>;
}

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
): SyncEngineSyncLifecycle {
  registerEngineSyncLifecycle(host, { kind: 'sync', adapter });
  return createSyncEngineSyncLifecycle(adapter);
}

export function registerAsyncEngineSyncLifecycle(
  host: object,
  adapter: AsyncEngineSyncLifecycleAdapter,
): AsyncEngineSyncLifecycle {
  registerEngineSyncLifecycle(host, { kind: 'async', adapter });
  return createAsyncEngineSyncLifecycle(adapter);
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
  return {
    schedule: {
      inspectSyncSchedule: (input) =>
        adapter.module().inspectSyncSchedule(input),
      enableSyncSchedule: (input) =>
        adapter.module().enableSyncSchedule(input),
      disableSyncSchedule: (input) =>
        adapter.module().disableSyncSchedule(input),
      updateSyncScheduleRecurrence: (input) =>
        adapter.module().updateSyncScheduleRecurrence(input),
      requestManualSyncRun: (input) =>
        adapter.module().requestManualSyncRun(input),
    },
    bootstrap: {
      inspectBootstrap: (input) =>
        adapter.module().inspectBootstrap(input),
      beginBootstrap: (input) => adapter.module().beginBootstrap(input),
      startBootstrap: (input) => adapter.module().startBootstrap(input),
      completeBootstrap: (input) =>
        adapter.module().completeBootstrap(input),
      failBootstrap: (input) => adapter.module().failBootstrap(input),
      activateBootstrap: (input) =>
        adapter.module().activateBootstrap(input),
      refreshBootstrap: (input) =>
        adapter.module().refreshBootstrap(input),
      reviewBootstrapPairing: (input) =>
        adapter.module().reviewBootstrapPairing(input),
      classifyBootstrapTargetOnly: (input) =>
        adapter.module().classifyBootstrapTargetOnly(input),
      acceptBootstrapProposals: (input) =>
        adapter.module().acceptBootstrapProposals(input),
    },
    occurrence: {
      acquirePolling: (input) => adapter.module().acquirePolling(input),
      applyReconciliationContribution: (contribution, occurrenceId, input) =>
        adapter.module().applyReconciliationContribution(
          contribution,
          occurrenceId,
          input,
        ),
      applyProcessContribution: (contribution, occurrenceId, input) =>
        adapter.module().applyProcessContribution(
          contribution,
          occurrenceId,
          input,
        ),
      applyFinalizationContribution: (contribution, occurrenceId, input) =>
        adapter.module().applyFinalizationContribution(
          contribution,
          occurrenceId,
          input,
        ),
      observeDesire: (input) => adapter.module().observeDesire(input),
      completeTriggerProcessing: (input) =>
        adapter.module().completeTriggerProcessing(input),
    },
    evidence: {
      getSyncProcessContributionEvidence: (transactionId) =>
        adapter.module().getSyncProcessContributionEvidence(transactionId),
      getReconciliationContributionEvidence: (reconciliationRunId) =>
        adapter.module().getReconciliationContributionEvidence(
          reconciliationRunId,
        ),
    },
  };
}

export function createAsyncEngineSyncLifecycle(
  adapter: AsyncEngineSyncLifecycleAdapter,
): AsyncEngineSyncLifecycle {
  return {
    schedule: {
      inspectSyncSchedule: (input) =>
        adapter.module().inspectSyncSchedule(input),
      enableSyncSchedule: (input) =>
        adapter.module().enableSyncSchedule(input),
      disableSyncSchedule: (input) =>
        adapter.module().disableSyncSchedule(input),
      updateSyncScheduleRecurrence: (input) =>
        adapter.module().updateSyncScheduleRecurrence(input),
      requestManualSyncRun: (input) =>
        adapter.module().requestManualSyncRun(input),
    },
    bootstrap: {
      inspectBootstrap: (input) =>
        adapter.module().inspectBootstrap(input),
      beginBootstrap: (input) => adapter.module().beginBootstrap(input),
      startBootstrap: (input) => adapter.module().startBootstrap(input),
      completeBootstrap: (input) =>
        adapter.module().completeBootstrap(input),
      failBootstrap: (input) => adapter.module().failBootstrap(input),
      activateBootstrap: (input) =>
        adapter.module().activateBootstrap(input),
      refreshBootstrap: (input) =>
        adapter.module().refreshBootstrap(input),
      reviewBootstrapPairing: (input) =>
        adapter.module().reviewBootstrapPairing(input),
      classifyBootstrapTargetOnly: (input) =>
        adapter.module().classifyBootstrapTargetOnly(input),
      acceptBootstrapProposals: (input) =>
        adapter.module().acceptBootstrapProposals(input),
    },
    occurrence: {
      acquirePolling: (input) => adapter.module().acquirePolling(input),
      applyReconciliationContribution: (contribution, occurrenceId, input) =>
        adapter.module().applyReconciliationContribution(
          contribution,
          occurrenceId,
          input,
        ),
      applyProcessContribution: (contribution, occurrenceId, input) =>
        adapter.module().applyProcessContribution(
          contribution,
          occurrenceId,
          input,
        ),
      applyFinalizationContribution: (contribution, occurrenceId, input) =>
        adapter.module().applyFinalizationContribution(
          contribution,
          occurrenceId,
          input,
        ),
      observeDesire: (input) => adapter.module().observeDesire(input),
      completeTriggerProcessing: (input) =>
        adapter.module().completeTriggerProcessing(input),
    },
    evidence: {
      getSyncProcessContributionEvidence: (transactionId) =>
        adapter.module().getSyncProcessContributionEvidence(transactionId),
      getReconciliationContributionEvidence: (reconciliationRunId) =>
        adapter.module().getReconciliationContributionEvidence(
          reconciliationRunId,
        ),
    },
  };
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
