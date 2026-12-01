// SPDX-License-Identifier: Apache-2.0
import {
  employeeEntityDefinition,
} from '../app/entities/employee.js';
import {
  personDisplayNameToNamesTransform,
  personEntityDefinition,
  personNamesToDisplayNameTransform,
} from '../app/entities/person.js';
import {
  hrEmployeeContract,
  hrSystemDefinition,
} from '../hr/entities/employee.js';
import {
  learningEmployeeContract,
  learningSystemDefinition,
} from '../learning/entities/employee.js';
import {
  createContractRegistry,
} from '../../engine/contracts/contract-registry.js';
import type {
  ContractRegistry,
  RegistryConfiguration,
} from '../../engine/contracts/contract-types.js';

export {
  employeeEntityDefinition,
} from '../app/entities/employee.js';
export {
  personDisplayNameToNamesTransform,
  personEntityDefinition,
  personNamesToDisplayNameTransform,
} from '../app/entities/person.js';
export {
  hrEmployeeContract,
  hrEmployeeIdInputSchema,
  hrEmployeeIdSchema,
  normaliseHrEmployeeId,
  hrEmployeeRecordSchema,
  hrSystemDefinition,
  type HrEmployeeRecord,
} from '../hr/entities/employee.js';
export {
  parseHrEmployeeInbound,
  type CanonicalEmployee,
} from '../hr/events/employee.js';
export {
  createPersonEmployeeActionOperationRegistry,
  learningEmployeeContract,
  learningSystemDefinition,
  toLearningEmployeeCreatePayload,
  toLearningEmployeeUpdatePayload,
} from '../learning/entities/employee.js';

export const personEmployeeRegistryConfiguration: RegistryConfiguration = {
  canonicalEntities: [
    personEntityDefinition,
    employeeEntityDefinition,
  ],
  systems: [
    hrSystemDefinition,
    learningSystemDefinition,
  ],
  contracts: [
    hrEmployeeContract,
    learningEmployeeContract,
  ],
  transforms: [
    personNamesToDisplayNameTransform,
    personDisplayNameToNamesTransform,
  ],
};

export default personEmployeeRegistryConfiguration;

let personEmployeeRegistry: ContractRegistry | undefined;

export function getPersonEmployeeRegistry(): ContractRegistry {
  personEmployeeRegistry ??= createContractRegistry(
    personEmployeeRegistryConfiguration,
  );
  return personEmployeeRegistry;
}
