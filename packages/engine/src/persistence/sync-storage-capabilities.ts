// SPDX-License-Identifier: Apache-2.0
import type {
  SyncPersistenceModule,
} from '../contracts/sync-persistence.js';
import type {
  AsyncPersistenceModule,
} from './app-persistence-contract.js';

export type SyncStorageDialect =
  | 'sqlite'
  | 'postgres'
  | 'mysql'
  | 'mariadb';

export type SyncStorageCapabilityName =
  | 'schedule'
  | 'syncOccurrence'
  | 'pollingReconciliation'
  | 'bootstrap'
  | 'identityDesiredState'
  | 'syncTarMaterialization';

export interface SyncStorageOperation {
  readonly capability: SyncStorageCapabilityName;
  readonly name: string;
}

export type SyncStorageSnapshot<Snapshot> =
  | {
      readonly kind: 'FOUND';
      readonly value: Snapshot;
    }
  | {
      readonly kind: 'MISSING';
    };

export type SyncStorageMutationOutcome =
  | {
      readonly kind: 'APPLIED' | 'CLAIMED';
      readonly affectedRows: number;
    }
  | {
      readonly kind: 'NO_CHANGE';
      readonly affectedRows: 0;
    }
  | {
      readonly kind: 'CONFLICT';
    };

export class SyncStorageOperationError extends Error {
  public readonly operation: string;
  public readonly dialect: SyncStorageDialect;

  public constructor(
    dialect: SyncStorageDialect,
    operation: SyncStorageOperation,
    cause: unknown,
  ) {
    const operationName = `${operation.capability}.${operation.name}`;
    super(
      `Sync storage operation ${operationName} failed on ${dialect}: ` +
        errorMessage(cause),
      { cause },
    );
    this.name = 'SyncStorageOperationError';
    this.operation = operationName;
    this.dialect = dialect;
  }
}

type SyncStorageMaybePromise<Result> = Result | Promise<Result>;
type SyncStorageModule =
  | SyncPersistenceModule
  | AsyncPersistenceModule<SyncPersistenceModule>;

type SyncStorageMethod<
  Method extends (...parameters: never[]) => unknown,
> = (
  ...parameters: Parameters<Method>
) => SyncStorageMaybePromise<Awaited<ReturnType<Method>>>;

export interface SyncStorageScheduleCapabilities {
  readonly inspect: SyncStorageMethod<
    SyncPersistenceModule['inspectSyncSchedule']
  >;
  readonly enable: SyncStorageMethod<
    SyncPersistenceModule['enableSyncSchedule']
  >;
  readonly disable: SyncStorageMethod<
    SyncPersistenceModule['disableSyncSchedule']
  >;
  readonly updateRecurrence: SyncStorageMethod<
    SyncPersistenceModule['updateSyncScheduleRecurrence']
  >;
  readonly requestManualRun: SyncStorageMethod<
    SyncPersistenceModule['requestManualSyncRun']
  >;
}

export interface SyncStorageOccurrenceCapabilities {
  readonly applyReconciliationContribution: SyncStorageMethod<
    SyncPersistenceModule['applyReconciliationContribution']
  >;
  readonly applyProcessContribution: SyncStorageMethod<
    SyncPersistenceModule['applyProcessContribution']
  >;
  readonly applyFinalizationContribution: SyncStorageMethod<
    SyncPersistenceModule['applyFinalizationContribution']
  >;
  readonly observeDesire: SyncStorageMethod<
    SyncPersistenceModule['observeDesire']
  >;
}

export interface SyncStoragePollingReconciliationCapabilities {
  readonly acquire: SyncStorageMethod<
    SyncPersistenceModule['acquirePolling']
  >;
  readonly loadProcessContributionEvidence: SyncStorageMethod<
    SyncPersistenceModule['getSyncProcessContributionEvidence']
  >;
  readonly loadReconciliationContributionEvidence: SyncStorageMethod<
    SyncPersistenceModule['getReconciliationContributionEvidence']
  >;
  readonly loadCompletedRun: SyncStorageMethod<
    SyncPersistenceModule['getCompletedPollingRun']
  >;
  readonly loadLatestCompleteRunId: SyncStorageMethod<
    SyncPersistenceModule['getLatestCompletePollingRunId']
  >;
  readonly listLatestLogs: SyncStorageMethod<
    SyncPersistenceModule['listLatestSyncLogs']
  >;
  readonly listRunLogs: SyncStorageMethod<
    SyncPersistenceModule['listSyncLogsForPollingRun']
  >;
  readonly findIdentity: SyncStorageMethod<
    SyncPersistenceModule['findReconciliationIdentity']
  >;
}

export interface SyncStorageBootstrapCapabilities {
  readonly loadLatest: SyncStorageMethod<
    SyncPersistenceModule['getLatestBootstrapRun']
  >;
  readonly loadSnapshots: SyncStorageMethod<
    SyncPersistenceModule['getBootstrapSnapshots']
  >;
  readonly isRequired: SyncStorageMethod<
    SyncPersistenceModule['isBootstrapRequired']
  >;
  readonly inspect: SyncStorageMethod<
    SyncPersistenceModule['inspectBootstrap']
  >;
  readonly begin: SyncStorageMethod<
    SyncPersistenceModule['beginBootstrap']
  >;
  readonly executeOperatorCommand: SyncStorageMethod<
    SyncPersistenceModule['executeBootstrapOperatorCommand']
  >;
  readonly complete: SyncStorageMethod<
    SyncPersistenceModule['completeBootstrap']
  >;
  readonly fail: SyncStorageMethod<
    SyncPersistenceModule['failBootstrap']
  >;
}

export interface SyncStorageIdentityDesiredStateCapabilities {
  readonly resolveCanonicalIdentity: SyncStorageMethod<
    SyncPersistenceModule['resolveCanonicalIdentity']
  >;
  readonly loadMappedTargetState: SyncStorageMethod<
    SyncPersistenceModule['getMappedTargetState']
  >;
  readonly countExclusiveMappingViolations: SyncStorageMethod<
    SyncPersistenceModule['countExclusiveMappingViolations']
  >;
  readonly hasOtherMappedExternalRecord: SyncStorageMethod<
    SyncPersistenceModule['hasOtherMappedExternalRecord']
  >;
  readonly hasActiveMapping: SyncStorageMethod<
    SyncPersistenceModule['hasActiveSyncMapping']
  >;
}

export interface SyncStorageTarMaterializationCapabilities {
  readonly completeTriggerProcessing: SyncStorageMethod<
    SyncPersistenceModule['completeTriggerProcessing']
  >;
  readonly isActionEligibleForDelivery: SyncStorageMethod<
    SyncPersistenceModule['isActionEligibleForDelivery']
  >;
  readonly updateDeliveryStatus: SyncStorageMethod<
    SyncPersistenceModule['updateDeliveryStatus']
  >;
}

export interface SyncStorageCapabilities {
  readonly schedule: SyncStorageScheduleCapabilities;
  readonly syncOccurrence: SyncStorageOccurrenceCapabilities;
  readonly pollingReconciliation:
    SyncStoragePollingReconciliationCapabilities;
  readonly bootstrap: SyncStorageBootstrapCapabilities;
  readonly identityDesiredState: SyncStorageIdentityDesiredStateCapabilities;
  readonly syncTarMaterialization: SyncStorageTarMaterializationCapabilities;
}

const selectedCapabilities = new WeakMap<object, SyncStorageCapabilities>();

export function registerSelectedSyncStorageCapabilities(
  adapter: object,
  dialect: SyncStorageDialect,
  module: SyncStorageModule,
): SyncStorageCapabilities {
  if (selectedCapabilities.has(adapter)) {
    throw new Error('APP Persistence Adapter already selected Sync storage');
  }
  const capabilities = createSyncStorageCapabilities(dialect, module);
  selectedCapabilities.set(adapter, capabilities);
  return capabilities;
}

export function getSelectedSyncStorageCapabilities(
  adapter: object,
): SyncStorageCapabilities {
  const capabilities = selectedCapabilities.get(adapter);
  if (capabilities === undefined) {
    throw new Error(
      'APP Persistence Adapter has no selected Sync storage capabilities',
    );
  }
  return capabilities;
}

export function createSyncStorageCapabilities(
  dialect: SyncStorageDialect,
  module: SyncStorageModule,
): SyncStorageCapabilities {
  return {
    schedule: {
      inspect: (input) => wrapStorageOperation(
        dialect,
        'schedule',
        'inspect',
        () => module.inspectSyncSchedule(input),
      ),
      enable: (input) => wrapStorageOperation(
        dialect,
        'schedule',
        'enable',
        () => module.enableSyncSchedule(input),
      ),
      disable: (input) => wrapStorageOperation(
        dialect,
        'schedule',
        'disable',
        () => module.disableSyncSchedule(input),
      ),
      updateRecurrence: (input) => wrapStorageOperation(
        dialect,
        'schedule',
        'updateRecurrence',
        () => module.updateSyncScheduleRecurrence(input),
      ),
      requestManualRun: (input) => wrapStorageOperation(
        dialect,
        'schedule',
        'requestManualRun',
        () => module.requestManualSyncRun(input),
      ),
    },
    syncOccurrence: {
      applyReconciliationContribution: (...parameters) =>
        wrapStorageOperation(
          dialect,
          'syncOccurrence',
          'applyReconciliationContribution',
          () => module.applyReconciliationContribution(...parameters),
        ),
      applyProcessContribution: (...parameters) => wrapStorageOperation(
        dialect,
        'syncOccurrence',
        'applyProcessContribution',
        () => module.applyProcessContribution(...parameters),
      ),
      applyFinalizationContribution: (...parameters) =>
        wrapStorageOperation(
          dialect,
          'syncOccurrence',
          'applyFinalizationContribution',
          () => module.applyFinalizationContribution(...parameters),
        ),
      observeDesire: (input) => wrapStorageOperation(
        dialect,
        'syncOccurrence',
        'observeDesire',
        () => module.observeDesire(input),
      ),
    },
    pollingReconciliation: {
      acquire: (input) => wrapStorageOperation(
        dialect,
        'pollingReconciliation',
        'acquire',
        () => module.acquirePolling(input),
      ),
      loadProcessContributionEvidence: (transactionId) =>
        wrapStorageOperation(
          dialect,
          'pollingReconciliation',
          'loadProcessContributionEvidence',
          () => module.getSyncProcessContributionEvidence(transactionId),
        ),
      loadReconciliationContributionEvidence: (reconciliationRunId) =>
        wrapStorageOperation(
          dialect,
          'pollingReconciliation',
          'loadReconciliationContributionEvidence',
          () => module.getReconciliationContributionEvidence(
            reconciliationRunId,
          ),
        ),
      loadCompletedRun: (...parameters) => wrapStorageOperation(
        dialect,
        'pollingReconciliation',
        'loadCompletedRun',
        () => module.getCompletedPollingRun(...parameters),
      ),
      loadLatestCompleteRunId: (...parameters) => wrapStorageOperation(
        dialect,
        'pollingReconciliation',
        'loadLatestCompleteRunId',
        () => module.getLatestCompletePollingRunId(...parameters),
      ),
      listLatestLogs: (...parameters) => wrapStorageOperation(
        dialect,
        'pollingReconciliation',
        'listLatestLogs',
        () => module.listLatestSyncLogs(...parameters),
      ),
      listRunLogs: (...parameters) => wrapStorageOperation(
        dialect,
        'pollingReconciliation',
        'listRunLogs',
        () => module.listSyncLogsForPollingRun(...parameters),
      ),
      findIdentity: (...parameters) => wrapStorageOperation(
        dialect,
        'pollingReconciliation',
        'findIdentity',
        () => module.findReconciliationIdentity(...parameters),
      ),
    },
    bootstrap: {
      loadLatest: (processName) => wrapStorageOperation(
        dialect,
        'bootstrap',
        'loadLatest',
        () => module.getLatestBootstrapRun(processName),
      ),
      loadSnapshots: (bootstrapRunId) => wrapStorageOperation(
        dialect,
        'bootstrap',
        'loadSnapshots',
        () => module.getBootstrapSnapshots(bootstrapRunId),
      ),
      isRequired: (processName) => wrapStorageOperation(
        dialect,
        'bootstrap',
        'isRequired',
        () => module.isBootstrapRequired(processName),
      ),
      inspect: (input) => wrapStorageOperation(
        dialect,
        'bootstrap',
        'inspect',
        () => module.inspectBootstrap(input),
      ),
      begin: (input) => wrapStorageOperation(
        dialect,
        'bootstrap',
        'begin',
        () => module.beginBootstrap(input),
      ),
      executeOperatorCommand: (command) => wrapStorageOperation(
        dialect,
        'bootstrap',
        'executeOperatorCommand',
        () => module.executeBootstrapOperatorCommand(command),
      ),
      complete: (input) => wrapStorageOperation(
        dialect,
        'bootstrap',
        'complete',
        () => module.completeBootstrap(input),
      ),
      fail: (input) => wrapStorageOperation(
        dialect,
        'bootstrap',
        'fail',
        () => module.failBootstrap(input),
      ),
    },
    identityDesiredState: {
      resolveCanonicalIdentity: (...parameters) => wrapStorageOperation(
        dialect,
        'identityDesiredState',
        'resolveCanonicalIdentity',
        () => module.resolveCanonicalIdentity(...parameters),
      ),
      loadMappedTargetState: (...parameters) => wrapStorageOperation(
        dialect,
        'identityDesiredState',
        'loadMappedTargetState',
        () => module.getMappedTargetState(...parameters),
      ),
      countExclusiveMappingViolations: (entityId) => wrapStorageOperation(
        dialect,
        'identityDesiredState',
        'countExclusiveMappingViolations',
        () => module.countExclusiveMappingViolations(entityId),
      ),
      hasOtherMappedExternalRecord: (...parameters) => wrapStorageOperation(
        dialect,
        'identityDesiredState',
        'hasOtherMappedExternalRecord',
        () => module.hasOtherMappedExternalRecord(...parameters),
      ),
      hasActiveMapping: (...parameters) => wrapStorageOperation(
        dialect,
        'identityDesiredState',
        'hasActiveMapping',
        () => module.hasActiveSyncMapping(...parameters),
      ),
    },
    syncTarMaterialization: {
      completeTriggerProcessing: (input) => wrapStorageOperation(
        dialect,
        'syncTarMaterialization',
        'completeTriggerProcessing',
        () => module.completeTriggerProcessing(input),
      ),
      isActionEligibleForDelivery: (actionId) => wrapStorageOperation(
        dialect,
        'syncTarMaterialization',
        'isActionEligibleForDelivery',
        () => module.isActionEligibleForDelivery(actionId),
      ),
      updateDeliveryStatus: (transactionId) => wrapStorageOperation(
        dialect,
        'syncTarMaterialization',
        'updateDeliveryStatus',
        () => module.updateDeliveryStatus(transactionId),
      ),
    },
  };
}

export function syncStorageSnapshot<Snapshot>(
  value: Snapshot | null | undefined,
): SyncStorageSnapshot<Snapshot> {
  return value === null || value === undefined
    ? { kind: 'MISSING' }
    : { kind: 'FOUND', value };
}

export function syncStorageMutationOutcome(input: {
  readonly operation: SyncStorageOperation;
  readonly dialect?: SyncStorageDialect;
  readonly affectedRows: number;
  readonly expectedRows: number;
  readonly success?: 'APPLIED' | 'CLAIMED';
}): SyncStorageMutationOutcome {
  if (
    !Number.isInteger(input.affectedRows) ||
    input.affectedRows < 0 ||
    !Number.isInteger(input.expectedRows) ||
    input.expectedRows < 1
  ) {
    throw new SyncStorageOperationError(
      input.dialect ?? 'sqlite',
      input.operation,
      new Error(
        `Invalid affected-row values ${input.affectedRows}/${input.expectedRows}`,
      ),
    );
  }
  if (input.affectedRows === 0) {
    return { kind: 'NO_CHANGE', affectedRows: 0 };
  }
  if (input.affectedRows === input.expectedRows) {
    return {
      kind: input.success ?? 'APPLIED',
      affectedRows: input.affectedRows,
    };
  }
  throw new SyncStorageOperationError(
    input.dialect ?? 'sqlite',
    input.operation,
    new Error(
      `Expected ${input.expectedRows} affected row(s), received ` +
        String(input.affectedRows),
    ),
  );
}

export function runSyncStorageOperation<Result>(input: {
  readonly dialect: SyncStorageDialect;
  readonly capability: SyncStorageCapabilityName;
  readonly name: string;
  readonly conflictOnKnownDuplicate?: boolean;
  readonly execute: () => Result | Promise<Result>;
}): Result | Promise<Result | SyncStorageMutationOutcome> {
  return wrapStorageOperation(
    input.dialect,
    input.capability,
    input.name,
    input.execute,
    input.conflictOnKnownDuplicate,
  );
}

function wrapStorageOperation<Result>(
  dialect: SyncStorageDialect,
  capability: SyncStorageCapabilityName,
  name: string,
  execute: () => Result | Promise<Result>,
  conflictOnKnownDuplicate = false,
): Result | Promise<Result | SyncStorageMutationOutcome> {
  const operation = { capability, name } as const;
  try {
    const result = execute();
    if (!isPromiseLike(result)) return result;
    return Promise.resolve(result).catch((error: unknown) =>
      storageFailure(dialect, operation, error, conflictOnKnownDuplicate));
  } catch (error) {
    return storageFailure(
      dialect,
      operation,
      error,
      conflictOnKnownDuplicate,
    );
  }
}

function storageFailure(
  dialect: SyncStorageDialect,
  operation: SyncStorageOperation,
  error: unknown,
  conflictOnKnownDuplicate: boolean,
): never | SyncStorageMutationOutcome {
  if (conflictOnKnownDuplicate && isKnownDuplicateError(error)) {
    return { kind: 'CONFLICT' };
  }
  if (error instanceof SyncStorageOperationError) throw error;
  throw new SyncStorageOperationError(dialect, operation, error);
}

function isKnownDuplicateError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || !('code' in error)) {
    return false;
  }
  const code = error.code;
  return code === '23505' || code === 'ER_DUP_ENTRY';
}

function isPromiseLike<Result>(
  value: Result | Promise<Result>,
): value is Promise<Result> {
  return typeof (value as Promise<Result>)?.then === 'function';
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
