// SPDX-License-Identifier: Apache-2.0
import type { HostContributionInput } from '../engine/contracts/host-contribution.js';
import { LearningApiDriver } from '../targets/learning-client.js';
import { LearningSqliteDriver } from '../targets/learning-sqlite-driver.js';

export const compatibilityActionDeliveryDriverContributions = [
  {
    name: 'learning-api',
    system: 'learning',
    connectionType: 'api',
    requiredRuntimeConfiguration: ['apiUrl', 'apiToken'],
    factory: ({ connection, mockOutbound }) => {
      if (connection.type !== 'api') {
        throw new Error('Learning API Driver requires an api connection');
      }
      if (!connection.apiToken) {
        throw new Error('Learning API Driver requires apiToken');
      }
      return new LearningApiDriver({
        baseUrl: connection.apiUrl,
        token: connection.apiToken,
        mockOutbound,
      });
    },
  },
  {
    name: 'learning-sqlite',
    system: 'learning',
    connectionType: 'sqlite',
    requiredRuntimeConfiguration: ['connectionString'],
    factory: ({ connection, mockOutbound }) => {
      if (connection.type !== 'sqlite') {
        throw new Error('Learning SQLite Driver requires a sqlite connection');
      }
      return new LearningSqliteDriver({
        connectionString: connection.connectionString,
        mockOutbound,
      });
    },
  },
] satisfies HostContributionInput['drivers'];

const contribution = {
  drivers: compatibilityActionDeliveryDriverContributions,
} satisfies HostContributionInput;

export default contribution;
