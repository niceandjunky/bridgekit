// SPDX-License-Identifier: Apache-2.0
import type { HostContributionInput } from '../../src/contracts/host-contribution.js';
import {
  fixtureActionOperations,
  fixtureRegistryConfiguration,
} from './fixture-contracts.js';
import { fixtureDriverContributions } from './fixture-drivers.js';

const contribution = {
  systems: fixtureRegistryConfiguration.systems,
  canonicalEntities: fixtureRegistryConfiguration.canonicalEntities,
  contracts: fixtureRegistryConfiguration.contracts,
  transforms: fixtureRegistryConfiguration.transforms,
  operations: fixtureActionOperations,
  processes: [{
    name: 'fixture-source-created',
    sourceSystem: 'hr',
    event: 'new-employee-joins',
    targetSystem: 'learning',
    process: {
      prepare: (trigger) => trigger.payload,
      transform: (_trigger, prepared) => {
        const data = (
          prepared as {
            data: {
              id: number;
              employeeId?: string;
              firstName: string;
              lastName: string;
              email: string;
            };
          }
        ).data;
        return {
          operation: 'learning.createEmployee',
          payload: {
            ...(data.employeeId === undefined
              ? {}
              : { employeeId: data.employeeId }),
            firstName: data.firstName,
            lastName: data.lastName,
            email: data.email,
          },
        };
      },
    },
  }],
  drivers: fixtureDriverContributions,
} satisfies HostContributionInput;

export default contribution;
