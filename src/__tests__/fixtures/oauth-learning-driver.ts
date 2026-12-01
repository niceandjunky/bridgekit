// SPDX-License-Identifier: Apache-2.0
import type { HostContributionInput } from '../../engine/contracts/host-contribution.js';
import { oauthAuthentication } from '@niceandjunky/bridgekit-baseline';
import { LearningApiDriver } from '@niceandjunky/bridgekit-hr-learning';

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
