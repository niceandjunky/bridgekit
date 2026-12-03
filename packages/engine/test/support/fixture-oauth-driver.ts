// SPDX-License-Identifier: Apache-2.0
import type { HostContributionInput } from '../../src/contracts/host-contribution.js';
import { FixtureApiDriver } from './fixture-drivers.js';

const contribution = {
  drivers: [{
    name: 'fixture-oauth',
    system: 'destination',
    connectionType: 'api',
    requiredRuntimeConfiguration: ['apiUrl'],
    factory: ({ connection, mockOutbound }) => {
      if (connection.type !== 'api') {
        throw new Error('Fixture OAuth Driver requires an api connection');
      }
      return new FixtureApiDriver({
        baseUrl: connection.apiUrl,
        authentication: {
          authenticate: (request) => ({
            ...request,
            headers: {
              ...request.headers,
              Authorization: 'Bearer worker-access-token',
            },
          }),
        },
        mockOutbound,
      });
    },
  }],
} satisfies HostContributionInput;

export default contribution;
