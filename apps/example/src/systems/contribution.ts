// SPDX-License-Identifier: Apache-2.0
import {
  defineHostContribution,
  type HostContribution,
} from '@niceandjunky/bridgekit-engine';
import type {
  ProcessReactionRegistry,
} from '@niceandjunky/bridgekit-engine';
import {
  ProcessReactionRegistry as RuntimeProcessReactionRegistry,
  registerProcessReactionContributions,
} from '@niceandjunky/bridgekit-engine';
import type {
  ContractRegistry,
} from '@niceandjunky/bridgekit-engine';
import {
  employeeEntityDefinition,
} from './app/entities/employee.js';
import {
  personDisplayNameToNamesTransform,
  personEntityDefinition,
  personNamesToDisplayNameTransform,
} from './app/entities/person.js';
import {
  hrEmployeeContract,
  hrSystemDefinition,
} from './hr/entities/employee.js';
import {
  learningEmployeeActionOperations,
  learningEmployeeContract,
  learningSystemDefinition,
} from './learning/entities/employee.js';
import {
  createHrEmployeeUpdatedToLearningProcess,
} from './learning/processes/hr-employee-updated.js';
import {
  createHrEmployeeSyncContribution,
  createHrEmployeeSyncToLearningProcess,
  createScheduledHrEmployeeSyncToLearningProcess,
} from './learning/processes/hr-employee-sync.js';
import {
  createHrNewEmployeeJoinsToLearningProcess,
} from './learning/processes/hr-new-employee-joins.js';
import {
  learningActionDeliveryDriverContributions,
} from '../drivers/cornerstone/action-delivery-drivers.js';
import {
  personEmployeeEntityPersistence,
  createEmployeeAbsenceFinalizationContribution,
} from './app/entity-persistence.js';
import {
  createEmployeeReconciliationContribution,
} from './app/entities/employee-reconciliation.js';
import type { SyncPolicy } from './registry.js';

export { bridgekitSyncSchedules } from './registry.js';

export const bridgekitSystemContribution: HostContribution =
  defineHostContribution({
    systems: [
      hrSystemDefinition,
      learningSystemDefinition,
    ],
    canonicalEntities: [
      personEntityDefinition,
      employeeEntityDefinition,
    ],
    contracts: [
      hrEmployeeContract,
      learningEmployeeContract,
    ],
    transforms: [
      personNamesToDisplayNameTransform,
      personDisplayNameToNamesTransform,
    ],
    operations: learningEmployeeActionOperations,
    processes: createBridgekitProcessContributions(),
    drivers: learningActionDeliveryDriverContributions,
    entityRepositories: personEmployeeEntityPersistence.repositories,
    migrations: personEmployeeEntityPersistence.migrations.map(
      (migration) => ({
        ...migration,
        dependsOn: [...migration.dependsOn],
      }),
    ),
    materializers: personEmployeeEntityPersistence.materializers,
    mappingSystemIds: personEmployeeEntityPersistence.mappingSystemIds,
    syncPersistenceContributions: (database) => ({
      contributions: [
        createEmployeeReconciliationContribution(database),
        createHrEmployeeSyncContribution(database),
        createEmployeeAbsenceFinalizationContribution(database),
      ],
    }),
  });

export const bridgekitSyncPolicies: readonly SyncPolicy[] = [
  {
    source: 'hr',
    target: 'learning',
    entity: 'Employee',
    fullCoverage: true,
    exclusive: true,
  },
];

export const bridgekitSystemRegistry: Readonly<
  Record<string, { enabled: boolean; description: string }>
> = {
  app: {
    enabled: true,
    description: 'Central mapping ledger',
  },
  ...Object.fromEntries(
    bridgekitSystemContribution.systems.map((system) => [
      system.name,
      {
        enabled: system.enabled,
        description: system.label,
      },
    ]),
  ),
};

export function createBridgekitProcessReactionRegistry(
  contractRegistry?: ContractRegistry,
  registry: ProcessReactionRegistry = new RuntimeProcessReactionRegistry(),
): ProcessReactionRegistry {
  registerProcessReactionContributions(
    registry,
    createBridgekitProcessContributions(contractRegistry),
  );
  return registry;
}

function createBridgekitProcessContributions(
  contractRegistry?: ContractRegistry,
): HostContribution['processes'] {
  return [
    createHrEmployeeSyncToLearningProcess(),
    createScheduledHrEmployeeSyncToLearningProcess(),
    createHrNewEmployeeJoinsToLearningProcess(contractRegistry),
    createHrEmployeeUpdatedToLearningProcess(contractRegistry),
  ];
}

export default bridgekitSystemContribution;
