// SPDX-License-Identifier: Apache-2.0
import type {
  HostContribution,
  RegistryConfiguration,
} from './contracts/host-contribution.js';
import {
  getEntityPersistenceContribution,
  getSyncPersistenceContributionsFactory,
} from './contracts/host-contribution.js';
import {
  createEntityPersistenceContribution,
  mergeEntityPersistenceContributions,
  type EntityPersistenceContribution,
} from './contracts/entity-persistence.js';
import {
  composeSyncPersistenceContributionFactories,
  type SyncPersistenceContributionsFactory,
} from './contracts/sync-persistence.js';

export interface WorkerContributionComposition {
  readonly entityPersistence: EntityPersistenceContribution;
  readonly registryConfiguration: RegistryConfiguration;
  readonly syncContributions: SyncPersistenceContributionsFactory;
  readonly hasSyncContributions: boolean;
}

export function composeWorkerContributions(
  contributions: readonly HostContribution[],
  baseEntityPersistence: EntityPersistenceContribution =
    createEntityPersistenceContribution({}),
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
      systems: contributions.flatMap(({ systems }) => systems),
      canonicalEntities:
        contributions.flatMap(({ canonicalEntities }) => canonicalEntities),
      contracts: contributions.flatMap(({ contracts }) => contracts),
      transforms: contributions.flatMap(({ transforms }) => transforms),
    },
    syncContributions:
      composeSyncPersistenceContributionFactories(syncFactories),
    hasSyncContributions: syncFactories.length > 0,
  };
}
