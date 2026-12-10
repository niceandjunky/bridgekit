// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod';
import type {
  HostContribution,
  HostContributionInput,
  RegistryConfiguration,
} from './contracts/host-contribution.js';
import {
  getEntityPersistenceContribution,
  getSyncPersistenceContributionsFactory,
  validateHostDriverContributions,
  validateHostContribution,
} from './contracts/host-contribution.js';
import type {
  ActionDeliveryDriverContribution,
} from './contracts/action-delivery-driver.js';
import {
  canonicalEntityDefinitionSchema,
  mappingTransformDefinitionSchema,
  systemDefinitionSchema,
  systemEntityContractSchema,
} from './contracts/contract-schemas.js';
import {
  createAsyncEntityPersistenceContribution,
  mergeEntityPersistenceContributions,
  type AsyncEntityPersistenceContribution,
} from './contracts/entity-persistence.js';
import {
  composeSyncPersistenceContributionFactories,
  type SyncPersistenceContributionsFactory,
} from './contracts/sync-persistence.js';

export interface WorkerContributionComposition {
  readonly entityPersistence: AsyncEntityPersistenceContribution;
  readonly registryConfiguration: RegistryConfiguration;
  readonly syncContributions: SyncPersistenceContributionsFactory;
  readonly hasSyncContributions: boolean;
}

export const workerRegistryConfigurationSchema = z.object({
  systems: z.array(systemDefinitionSchema),
  canonicalEntities: z.array(canonicalEntityDefinitionSchema),
  contracts: z.array(systemEntityContractSchema),
  transforms: z.array(mappingTransformDefinitionSchema),
}).strict();

export async function loadWorkerHostContributions(
  moduleReferences: readonly string[],
  registryConfiguration?: RegistryConfiguration,
): Promise<HostContribution[]> {
  const contributions: HostContribution[] = [];
  let registered = registryConfiguration;
  for (const moduleReference of moduleReferences) {
    const imported = await import(moduleReference) as {
      default: HostContributionInput;
    };
    const contribution = validateHostContribution(imported.default, registered);
    contributions.push(contribution);
    registered = {
      systems: [
        ...(registered?.systems ?? []),
        ...contribution.systems,
      ],
      canonicalEntities: [
        ...(registered?.canonicalEntities ?? []),
        ...contribution.canonicalEntities,
      ],
      contracts: [
        ...(registered?.contracts ?? []),
        ...contribution.contracts,
      ],
      transforms: [
        ...(registered?.transforms ?? []),
        ...contribution.transforms,
      ],
    };
  }
  return contributions;
}

export async function loadWorkerDriverContributions(
  moduleReferences: readonly string[],
): Promise<ActionDeliveryDriverContribution[]> {
  const contributions: ActionDeliveryDriverContribution[] = [];
  for (const moduleReference of moduleReferences) {
    const imported = await import(moduleReference) as {
      default: unknown;
    };
    contributions.push(
      ...validateHostDriverContributions(imported.default),
    );
  }
  return contributions;
}

export function composeWorkerContributions(
  contributions: readonly HostContribution[],
  baseEntityPersistence: AsyncEntityPersistenceContribution =
    createAsyncEntityPersistenceContribution({}),
  baseRegistryConfiguration: RegistryConfiguration = {
    systems: [],
    canonicalEntities: [],
    contracts: [],
    transforms: [],
  },
): WorkerContributionComposition {
  let entityPersistence = baseEntityPersistence;
  const syncFactories: SyncPersistenceContributionsFactory[] = [];
  for (const contribution of contributions) {
    entityPersistence = mergeEntityPersistenceContributions(
      entityPersistence,
      getEntityPersistenceContribution(contribution),
    );
    const factory = getSyncPersistenceContributionsFactory(contribution);
    if (factory !== undefined) syncFactories.push(factory);
  }
  return {
    entityPersistence,
    registryConfiguration: {
      systems: [
        ...baseRegistryConfiguration.systems,
        ...contributions.flatMap(({ systems }) => systems),
      ],
      canonicalEntities: [
        ...baseRegistryConfiguration.canonicalEntities,
        ...contributions.flatMap(({ canonicalEntities }) =>
          canonicalEntities),
      ],
      contracts: [
        ...baseRegistryConfiguration.contracts,
        ...contributions.flatMap(({ contracts }) => contracts),
      ],
      transforms: [
        ...baseRegistryConfiguration.transforms,
        ...contributions.flatMap(({ transforms }) => transforms),
      ],
    },
    syncContributions:
      composeSyncPersistenceContributionFactories(syncFactories),
    hasSyncContributions: syncFactories.length > 0,
  };
}
