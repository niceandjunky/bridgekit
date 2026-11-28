// SPDX-License-Identifier: Apache-2.0
import type { HostContributionInput } from '../../engine/contracts/host-contribution.js';
import { oauthAuthentication } from '../../drivers/api/authentication.js';
import { LearningApiDriver } from '../../drivers/cornerstone/learning-client.js';

const contribution = {
  drivers: [{
    name: 'learning-oauth',
    system: 'learning',
    connectionType: 'api',
    requiredRuntimeConfiguration: ['apiUrl'],
    factory: ({ connection, mockOutbound }) => {
      if (connection.type !== 'api') {
        throw new Error('Learning OAuth Driver requires an api connection');
      }
      return new LearningApiDriver({
        baseUrl: connection.apiUrl,
        authentication: oauthAuthentication({
          getAccessToken: async () => 'worker-access-token',
        }),
        mockOutbound,
      });
    },
  }],
} satisfies HostContributionInput;

export default contribution;
