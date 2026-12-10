// SPDX-License-Identifier: Apache-2.0
import type { HostContributionInput } from '@niceandjunky/bridgekit-engine';
import { LearningApiDriver } from './learning-client.js';
import { LearningSqliteDriver } from './learning-sqlite-driver.js';

export const learningActionDeliveryDriverContributions = [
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
    factory: ({ connection, databaseSession, mockOutbound }) => {
      if (connection.type !== 'sqlite') {
        throw new Error('Learning SQLite Driver requires a sqlite connection');
      }
      if (!mockOutbound && databaseSession === undefined) {
        throw new Error('Learning SQLite Driver requires a Database Session');
      }
      return new LearningSqliteDriver({
        connectionString: connection.connectionString,
        mockOutbound,
        ...(databaseSession === undefined ? {} : { databaseSession }),
      });
    },
  },
] satisfies HostContributionInput['drivers'];

const contribution = {
  drivers: learningActionDeliveryDriverContributions,
} satisfies HostContributionInput;

export default contribution;
