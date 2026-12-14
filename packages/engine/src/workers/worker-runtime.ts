// SPDX-License-Identifier: Apache-2.0
import type {
  HostContribution,
  RegistryConfiguration,
} from '../contracts/host-contribution.js';
import { createContractRegistry } from '../contracts/contract-registry.js';
import type {
  AsyncEntityPersistenceContribution,
} from '../contracts/entity-persistence.js';
import {
  openAsyncAppPersistence,
} from '../persistence/app-persistence.js';
import type {
  AsyncAppPersistence,
} from '../persistence/app-persistence-contract.js';
import {
  composeWorkerContributions,
  loadWorkerHostContributions,
  type WorkerContributionComposition,
} from '../worker-contribution-composition.js';
import {
  workerAppPersistenceOptions,
  type WorkerAppDatabaseInput,
} from './worker-app-database.js';

export interface WorkerRuntimeOptions extends WorkerAppDatabaseInput {
  readonly hostContributionModules?: readonly string[];
  readonly registryConfigurationModules?: readonly string[];
  readonly registryConfiguration?: RegistryConfiguration;
  readonly baseEntityPersistence?: AsyncEntityPersistenceContribution;
  readonly contractRegistryMode?:
    | 'always'
    | 'with-sync-contributions';
  readonly persistenceEntityMode?:
    | 'composed'
    | 'base-without-sync-contributions';
}

export interface WorkerRuntimeContext {
  readonly persistence: AsyncAppPersistence;
  readonly hostContributions: readonly HostContribution[];
  readonly composition: WorkerContributionComposition;
}

interface WorkerRuntimeOperationFailure {
  readonly error: unknown;
}

const cleanupFailures = new WeakSet<object>();

export async function withWorkerRuntime<Result>(
  options: WorkerRuntimeOptions,
  operation: (runtime: WorkerRuntimeContext) => Result | Promise<Result>,
): Promise<Result> {
  const registryConfiguration =
    await loadWorkerRegistryConfigurationModules(
      options.registryConfiguration,
      options.registryConfigurationModules ?? [],
    );
  const hostContributions = await loadWorkerHostContributions(
    options.hostContributionModules ?? [],
    registryConfiguration,
  );
  const composition = composeWorkerContributions(
    hostContributions,
    options.baseEntityPersistence,
    registryConfiguration,
  );
  const contractRegistry =
    options.contractRegistryMode === 'always'
    || composition.hasSyncContributions
      ? createContractRegistry(composition.registryConfiguration)
      : undefined;
  const persistence = await openAsyncAppPersistence({
    ...workerAppPersistenceOptions(options),
    entityPersistence:
      options.persistenceEntityMode ===
        'base-without-sync-contributions'
        && !composition.hasSyncContributions
        ? options.baseEntityPersistence
        : composition.entityPersistence,
    syncContributions: composition.syncContributions,
  }, contractRegistry);
  let closed = false;
  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    await persistence.close();
  };
  return withWorkerRuntimeCleanup(
    () => operation({
      persistence,
      hostContributions,
      composition,
    }),
    close,
  );
}

export async function withWorkerRuntimeCleanup<Result>(
  operation: () => Result | Promise<Result>,
  cleanup: () => Promise<void>,
): Promise<Result> {
  let operationFailure: WorkerRuntimeOperationFailure | undefined;
  try {
    return await operation();
  } catch (operationError) {
    operationFailure = { error: operationError };
    throw operationError;
  } finally {
    await closeWorkerRuntimeResources(cleanup, operationFailure);
  }
}

async function closeWorkerRuntimeResources(
  cleanup: () => Promise<void>,
  operationFailure: WorkerRuntimeOperationFailure | undefined,
): Promise<void> {
  try {
    await cleanup();
  } catch (cleanupError) {
    const error = operationFailure === undefined
      ? cleanupError
      : combineWorkerRuntimeErrors(operationFailure.error, cleanupError);
    throw rememberCleanupFailure(error);
  }
}

export function isWorkerRuntimeCleanupFailure(error: unknown): boolean {
  return isObject(error) && cleanupFailures.has(error);
}

async function loadWorkerRegistryConfigurationModules(
  initial: RegistryConfiguration | undefined,
  moduleReferences: readonly string[],
): Promise<RegistryConfiguration | undefined> {
  let configuration = initial;
  for (const moduleReference of moduleReferences) {
    const imported = await import(moduleReference) as {
      default: RegistryConfiguration;
    };
    configuration = mergeRegistryConfigurations(
      configuration ?? emptyRegistryConfiguration(),
      imported.default,
    );
  }
  return configuration;
}

function mergeRegistryConfigurations(
  base: RegistryConfiguration,
  contribution: RegistryConfiguration,
): RegistryConfiguration {
  return {
    systems: [...base.systems, ...contribution.systems],
    canonicalEntities: [
      ...base.canonicalEntities,
      ...contribution.canonicalEntities,
    ],
    contracts: [...base.contracts, ...contribution.contracts],
    transforms: [...base.transforms, ...contribution.transforms],
  };
}

function emptyRegistryConfiguration(): RegistryConfiguration {
  return {
    systems: [],
    canonicalEntities: [],
    contracts: [],
    transforms: [],
  };
}

function combineWorkerRuntimeErrors(
  operationError: unknown,
  cleanupError: unknown,
): AggregateError {
  return new AggregateError(
    [operationError, cleanupError],
    'Worker runtime operation and cleanup both failed',
    { cause: operationError },
  );
}

function rememberCleanupFailure(error: unknown): unknown {
  if (isObject(error)) {
    cleanupFailures.add(error);
    return error;
  }
  const wrapped = new Error(
    'Worker runtime cleanup failed with a non-Error value',
    { cause: error },
  );
  cleanupFailures.add(wrapped);
  return wrapped;
}

function isObject(value: unknown): value is object {
  return value !== null
    && (typeof value === 'object' || typeof value === 'function');
}
