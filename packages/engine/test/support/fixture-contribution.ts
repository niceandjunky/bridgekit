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
    sourceSystem: 'origin',
    event: 'record-created',
    targetSystem: 'destination',
    process: {
      prepare: (trigger) => trigger.payload,
      transform: (_trigger, prepared) => {
        const data = (
          prepared as {
            data: {
              id: number;
              recordKey?: string;
              firstName: string;
              lastName: string;
              email: string;
            };
          }
        ).data;
        return {
          operation: 'destination.createProfile',
          payload: {
            ...(data.recordKey === undefined
              ? {}
              : { recordKey: data.recordKey }),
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
