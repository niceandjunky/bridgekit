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

type EngineSyncLifecycleEffects =
  | SyncEngineSyncLifecyclePersistenceEffects
  | AsyncEngineSyncLifecyclePersistenceEffects;

function createEngineSyncLifecycleTransition<
  Method extends keyof SyncPersistenceModule,
>(
  effects: EngineSyncLifecycleEffects,
  method: Method,
): (
  ...parameters: SyncPersistenceModule[Method] extends (
    ...parameters: infer Parameters
  ) => unknown
    ? Parameters
    : never
) => unknown {
  return (...parameters) =>
    dispatchEngineSyncLifecycleEffect(
      effects,
      method,
      parameters as never[],
    );
}

const ENGINE_SYNC_SCHEDULE_TRANSITION_MODULE = {
  create(effects: EngineSyncLifecycleEffects) {
    return {
      inspectSyncSchedule:
        createEngineSyncLifecycleTransition(effects, 'inspectSyncSchedule'),
      enableSyncSchedule:
        createEngineSyncLifecycleTransition(effects, 'enableSyncSchedule'),
      disableSyncSchedule:
        createEngineSyncLifecycleTransition(effects, 'disableSyncSchedule'),
      updateSyncScheduleRecurrence:
        createEngineSyncLifecycleTransition(
          effects,
          'updateSyncScheduleRecurrence',
        ),
      requestManualSyncRun:
        createEngineSyncLifecycleTransition(effects, 'requestManualSyncRun'),
    };
  },
};

const ENGINE_SYNC_BOOTSTRAP_TRANSITION_MODULE = {
  create(effects: EngineSyncLifecycleEffects) {
    return {
      inspectBootstrap:
        createEngineSyncLifecycleTransition(effects, 'inspectBootstrap'),
      beginBootstrap:
        createEngineSyncLifecycleTransition(effects, 'beginBootstrap'),
      executeBootstrapOperatorCommand:
        createEngineSyncLifecycleTransition(
          effects,
          'executeBootstrapOperatorCommand',
        ),
      completeBootstrap:
        createEngineSyncLifecycleTransition(effects, 'completeBootstrap'),
      failBootstrap:
        createEngineSyncLifecycleTransition(effects, 'failBootstrap'),
    };
  },
};

const ENGINE_SYNC_OCCURRENCE_TRANSITION_MODULE = {
  create(effects: EngineSyncLifecycleEffects) {
    return {
      acquirePolling:
        createEngineSyncLifecycleTransition(effects, 'acquirePolling'),
      applyReconciliationContribution:
        createEngineSyncLifecycleTransition(
          effects,
          'applyReconciliationContribution',
        ),
      applyProcessContribution:
        createEngineSyncLifecycleTransition(
          effects,
          'applyProcessContribution',
        ),
      applyFinalizationContribution:
        createEngineSyncLifecycleTransition(
          effects,
          'applyFinalizationContribution',
        ),
      observeDesire:
        createEngineSyncLifecycleTransition(effects, 'observeDesire'),
      completeTriggerProcessing:
        createEngineSyncLifecycleTransition(
          effects,
          'completeTriggerProcessing',
        ),
    };
  },
};

const ENGINE_SYNC_EVIDENCE_TRANSITION_MODULE = {
  create(effects: EngineSyncLifecycleEffects) {
    return {
      getSyncProcessContributionEvidence:
        createEngineSyncLifecycleTransition(
          effects,
          'getSyncProcessContributionEvidence',
        ),
      getReconciliationContributionEvidence:
        createEngineSyncLifecycleTransition(
          effects,
          'getReconciliationContributionEvidence',
        ),
    };
  },
};

const ENGINE_SYNC_LIFECYCLE_TRANSITION_MODULES = [
  ENGINE_SYNC_SCHEDULE_TRANSITION_MODULE,
  ENGINE_SYNC_BOOTSTRAP_TRANSITION_MODULE,
  ENGINE_SYNC_OCCURRENCE_TRANSITION_MODULE,
  ENGINE_SYNC_EVIDENCE_TRANSITION_MODULE,
] as const;

type EngineSyncLifecycleMethod =
  | keyof ReturnType<typeof ENGINE_SYNC_SCHEDULE_TRANSITION_MODULE.create>
  | keyof ReturnType<typeof ENGINE_SYNC_BOOTSTRAP_TRANSITION_MODULE.create>
  | keyof ReturnType<typeof ENGINE_SYNC_OCCURRENCE_TRANSITION_MODULE.create>
  | keyof ReturnType<typeof ENGINE_SYNC_EVIDENCE_TRANSITION_MODULE.create>;

const ENGINE_SYNC_LIFECYCLE_READ_METHODS = [
  'inspectSyncSchedule',
  'inspectBootstrap',
  'getSyncProcessContributionEvidence',
  'getReconciliationContributionEvidence',
] as const satisfies readonly EngineSyncLifecycleMethod[];

type EngineSyncLifecycleReadMethod =
  typeof ENGINE_SYNC_LIFECYCLE_READ_METHODS[number];

type EngineSyncLifecycleWriteMethod =
  Exclude<EngineSyncLifecycleMethod, EngineSyncLifecycleReadMethod>;

type EngineSyncLifecyclePersistenceMode = 'sync' | 'async';

type EngineSyncLifecyclePersistenceModule<
  Mode extends EngineSyncLifecyclePersistenceMode,
> = Mode extends 'async'
  ? AsyncPersistenceModule<SyncPersistenceModule>
  : SyncPersistenceModule;

type EngineSyncLifecyclePersistenceOperation<
  Module extends object,
  Method extends keyof Module,
> = {
  readonly kind: Method;
  readonly parameters: Module[Method] extends (...parameters: infer Parameters)
    => unknown
    ? Parameters
    : never;
};

type EngineSyncLifecyclePersistenceOperations<
  Module extends object,
  Method extends keyof Module,
> = {
  [Operation in Method]:
    EngineSyncLifecyclePersistenceOperation<Module, Operation>;
}[Method];

type EngineSyncLifecyclePersistenceResult<
  Module extends object,
  Operation extends EngineSyncLifecyclePersistenceOperations<
    Module,
    Extract<keyof Module, keyof Module>
  >,
> = Operation['kind'] extends keyof Module
  ? Module[Operation['kind']] extends (
    ...parameters: never[]
  ) => infer Result
    ? Result
    : never
  : never;

export type EngineSyncSchedulePolicy =
  Pick<
    SyncPersistenceModule,
    keyof ReturnType<typeof ENGINE_SYNC_SCHEDULE_TRANSITION_MODULE.create>
  >;

export type EngineSyncBootstrapLifecycle =
  Pick<
    SyncPersistenceModule,
    keyof ReturnType<typeof ENGINE_SYNC_BOOTSTRAP_TRANSITION_MODULE.create>
  >;

export type EngineSyncOccurrenceLifecycle =
  Pick<
    SyncPersistenceModule,
    keyof ReturnType<typeof ENGINE_SYNC_OCCURRENCE_TRANSITION_MODULE.create>
  >;

export type EngineSyncEvidencePolicy =
  Pick<
    SyncPersistenceModule,
    keyof ReturnType<typeof ENGINE_SYNC_EVIDENCE_TRANSITION_MODULE.create>
  >;

export type SyncEngineSyncLifecycle =
  EngineSyncSchedulePolicy
  & EngineSyncBootstrapLifecycle
  & EngineSyncOccurrenceLifecycle
  & EngineSyncEvidencePolicy;

export type AsyncEngineSyncLifecycle =
  AsyncPersistenceModule<SyncEngineSyncLifecycle>;

export interface EngineSyncLifecyclePersistenceEffects<
  Mode extends EngineSyncLifecyclePersistenceMode,
> {
  read<
    Operation extends EngineSyncLifecyclePersistenceReadOperation<Mode>
  >(
    operation: Operation,
  ): EngineSyncLifecyclePersistenceResult<
    EngineSyncLifecyclePersistenceModule<Mode>,
    Operation
  >;
  write<
    Operation extends EngineSyncLifecyclePersistenceWriteOperation<Mode>
  >(
    operation: Operation,
  ): EngineSyncLifecyclePersistenceResult<
    EngineSyncLifecyclePersistenceModule<Mode>,
    Operation
  >;
}

export type SyncEngineSyncLifecyclePersistenceEffects =
  EngineSyncLifecyclePersistenceEffects<'sync'>;

export type AsyncEngineSyncLifecyclePersistenceEffects =
  EngineSyncLifecyclePersistenceEffects<'async'>;

type EngineSyncLifecyclePersistenceReadOperation<
  Mode extends EngineSyncLifecyclePersistenceMode,
> =
  EngineSyncLifecyclePersistenceOperations<
    EngineSyncLifecyclePersistenceModule<Mode>,
    EngineSyncLifecycleReadMethod
  >;

type EngineSyncLifecyclePersistenceWriteOperation<
  Mode extends EngineSyncLifecyclePersistenceMode,
> =
  EngineSyncLifecyclePersistenceOperations<
    EngineSyncLifecyclePersistenceModule<Mode>,
    EngineSyncLifecycleWriteMethod
  >;

export type SyncEngineSyncLifecyclePersistenceReadOperation =
  EngineSyncLifecyclePersistenceReadOperation<'sync'>;

export type SyncEngineSyncLifecyclePersistenceWriteOperation =
  EngineSyncLifecyclePersistenceWriteOperation<'sync'>;

export type AsyncEngineSyncLifecyclePersistenceReadOperation =
  EngineSyncLifecyclePersistenceReadOperation<'async'>;

export type AsyncEngineSyncLifecyclePersistenceWriteOperation =
  EngineSyncLifecyclePersistenceWriteOperation<'async'>;

export type SyncEngineSyncLifecycleEffectsAdapter =
  | SyncEngineSyncLifecyclePersistenceEffects
  | {
      readonly effects:
        | SyncEngineSyncLifecyclePersistenceEffects
        | (() => SyncEngineSyncLifecyclePersistenceEffects);
    };

export type AsyncEngineSyncLifecycleEffectsAdapter =
  | AsyncEngineSyncLifecyclePersistenceEffects
  | {
      readonly effects:
        | AsyncEngineSyncLifecyclePersistenceEffects
        | (() => AsyncEngineSyncLifecyclePersistenceEffects);
    };

type SyncEngineSyncLifecycleRegistrationAdapter =
  SyncEngineSyncLifecycleEffectsAdapter;

type AsyncEngineSyncLifecycleRegistrationAdapter =
  AsyncEngineSyncLifecycleEffectsAdapter;

const ENGINE_SYNC_LIFECYCLE_REGISTRATION = Symbol.for(
  '@niceandjunky/bridgekit/engine-sync-lifecycle-registration',
);

type EngineSyncLifecycleRegistration =
  | {
      readonly kind: 'sync';
      readonly adapter: SyncEngineSyncLifecycleRegistrationAdapter;
    }
  | {
      readonly kind: 'async';
      readonly adapter: AsyncEngineSyncLifecycleRegistrationAdapter;
    };

type EngineSyncLifecycleRegisteredHost = {
  [key: symbol]: EngineSyncLifecycleRegistration | undefined;
};

export function registerSyncEngineSyncLifecycle(
  host: object,
  adapter: SyncEngineSyncLifecycleRegistrationAdapter,
): void {
  registerEngineSyncLifecycle(host, { kind: 'sync', adapter });
}

export function registerAsyncEngineSyncLifecycle(
  host: object,
  adapter: AsyncEngineSyncLifecycleRegistrationAdapter,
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
  adapter: SyncEngineSyncLifecycleRegistrationAdapter,
): SyncEngineSyncLifecycle {
  return createEngineSyncLifecycleFacade(
    resolveEngineSyncLifecycleEffects(adapter),
  );
}

export function createAsyncEngineSyncLifecycle(
  adapter: AsyncEngineSyncLifecycleRegistrationAdapter,
): AsyncEngineSyncLifecycle {
  return createEngineSyncLifecycleFacade(
    resolveEngineSyncLifecycleEffects(adapter),
  );
}

export function createSyncEngineSyncLifecyclePersistenceEffects(
  module: SyncPersistenceModule,
): SyncEngineSyncLifecyclePersistenceEffects {
  return createEngineSyncLifecyclePersistenceEffects(module);
}

export function createAsyncEngineSyncLifecyclePersistenceEffects(
  module: AsyncPersistenceModule<SyncPersistenceModule>,
): AsyncEngineSyncLifecyclePersistenceEffects {
  return createEngineSyncLifecyclePersistenceEffects(module);
}

function createEngineSyncLifecyclePersistenceEffects(
  module: SyncPersistenceModule,
): SyncEngineSyncLifecyclePersistenceEffects;
function createEngineSyncLifecyclePersistenceEffects(
  module: AsyncPersistenceModule<SyncPersistenceModule>,
): AsyncEngineSyncLifecyclePersistenceEffects;
function createEngineSyncLifecyclePersistenceEffects(
  module:
    | SyncPersistenceModule
    | AsyncPersistenceModule<SyncPersistenceModule>,
):
  | SyncEngineSyncLifecyclePersistenceEffects
  | AsyncEngineSyncLifecyclePersistenceEffects {
  return {
    read: (operation) => dispatchEngineSyncLifecycleOperation(module, operation),
    write: (operation) =>
      dispatchEngineSyncLifecycleOperation(module, operation),
  } as SyncEngineSyncLifecyclePersistenceEffects
    & AsyncEngineSyncLifecyclePersistenceEffects;
}

function createEngineSyncLifecycleFacade(
  effects: SyncEngineSyncLifecyclePersistenceEffects,
): SyncEngineSyncLifecycle;
function createEngineSyncLifecycleFacade(
  effects: AsyncEngineSyncLifecyclePersistenceEffects,
): AsyncEngineSyncLifecycle;
function createEngineSyncLifecycleFacade(
  effects: EngineSyncLifecycleEffects,
): SyncEngineSyncLifecycle | AsyncEngineSyncLifecycle {
  return Object.assign(
    {},
    ...ENGINE_SYNC_LIFECYCLE_TRANSITION_MODULES.map((module) =>
      module.create(effects)
    ),
  ) as AsyncEngineSyncLifecycle;
}

function dispatchEngineSyncLifecycleEffect<
  Effects extends EngineSyncLifecycleEffects,
>(
  effects: Effects,
  kind: EngineSyncLifecycleMethod,
  parameters: never[],
): unknown {
  const operation = { kind, parameters };
  if (ENGINE_SYNC_LIFECYCLE_READ_METHODS.includes(
    kind as EngineSyncLifecycleReadMethod,
  )) {
    return effects.read(
      operation as SyncEngineSyncLifecyclePersistenceReadOperation &
        AsyncEngineSyncLifecyclePersistenceReadOperation,
    );
  }
  return effects.write(
    operation as SyncEngineSyncLifecyclePersistenceWriteOperation &
      AsyncEngineSyncLifecyclePersistenceWriteOperation,
  );
}

function dispatchEngineSyncLifecycleOperation<
  Module extends
    | SyncPersistenceModule
    | AsyncPersistenceModule<SyncPersistenceModule>,
  Operation extends
    | SyncEngineSyncLifecyclePersistenceReadOperation
    | SyncEngineSyncLifecyclePersistenceWriteOperation
    | AsyncEngineSyncLifecyclePersistenceReadOperation
    | AsyncEngineSyncLifecyclePersistenceWriteOperation,
>(
  module: Module,
  operation: Operation,
): EngineSyncLifecyclePersistenceResult<
  Module,
  Operation
> {
  const method = module[operation.kind];
  return Reflect.apply(
    method,
    module,
    operation.parameters,
  ) as EngineSyncLifecyclePersistenceResult<Module, Operation>;
}

function resolveEngineSyncLifecycleEffects<Effects extends object>(
  adapter: Effects | { readonly effects: Effects | (() => Effects) },
): Effects {
  if ('effects' in adapter) {
    return typeof adapter.effects === 'function'
      ? adapter.effects()
      : adapter.effects;
  }
  return adapter;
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
