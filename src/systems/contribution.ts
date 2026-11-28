// SPDX-License-Identifier: Apache-2.0
import {
  defineHostContribution,
  type HostContribution,
} from '../engine/contracts/host-contribution.js';
import type {
  ProcessReactionRegistry,
} from '../engine/contracts/process-reaction.js';
import type {
  ContractRegistry,
} from './contracts/types.js';
import {
  createProcessReactionRegistry,
  registerProcessReactionContributions,
} from '../adapters/registry.js';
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
  hrEmployeeUpdatedToLearningProcess,
} from './learning/processes/hr-employee-updated.js';
import {
  createHrNewEmployeeJoinsToLearningProcess,
  hrNewEmployeeJoinsToLearningProcess,
} from './learning/processes/hr-new-employee-joins.js';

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
    processes: [
      hrNewEmployeeJoinsToLearningProcess,
      hrEmployeeUpdatedToLearningProcess,
    ],
  });

export function createBridgekitProcessReactionRegistry(
  contractRegistry?: ContractRegistry,
): ProcessReactionRegistry {
  const registry = createProcessReactionRegistry();
  registerProcessReactionContributions(
    registry,
    [
      createHrNewEmployeeJoinsToLearningProcess(contractRegistry),
      createHrEmployeeUpdatedToLearningProcess(contractRegistry),
    ],
  );
  return registry;
}

export default bridgekitSystemContribution;
