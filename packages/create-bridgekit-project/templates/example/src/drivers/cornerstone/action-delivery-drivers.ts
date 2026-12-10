// SPDX-License-Identifier: Apache-2.0
import type {
  ActionDeliveryDriverContribution,
  DatabaseConnectionType,
  HostContributionInput,
} from '@niceandjunky/bridgekit-engine';
import { LearningApiDriver } from './learning-client.js';
import {
  LearningDatabaseDriver,
} from './learning-sqlite-driver.js';

const remoteDatabaseConnectionTypes = [
  'mysql',
  'mariadb',
  'postgres',
] as const;

type LearningDatabaseDriverContribution =
  Omit<ActionDeliveryDriverContribution, 'requiredRuntimeConfiguration'> & {
    requiredRuntimeConfiguration: string[];
  };

function learningDatabaseDriverContribution(
  connectionType: DatabaseConnectionType,
): LearningDatabaseDriverContribution {
  return {
    name: `learning-${connectionType}`,
    system: 'learning',
    connectionType,
    requiredRuntimeConfiguration: ['connectionString'],
    factory: ({ connection, databaseSession, mockOutbound }) => {
      if (connection.type !== connectionType) {
        throw new Error(
          `Learning ${connectionType} Driver requires a ${connectionType} connection`,
        );
      }
      if (!mockOutbound && databaseSession === undefined) {
        throw new Error(
          `Learning ${connectionType} Driver requires a Database Session`,
        );
      }
      return new LearningDatabaseDriver({
        connectionType,
        mockOutbound,
        ...(databaseSession === undefined ? {} : { databaseSession }),
      });
    },
  };
}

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
    ...learningDatabaseDriverContribution('sqlite'),
  },
  ...remoteDatabaseConnectionTypes.map(learningDatabaseDriverContribution),
] satisfies HostContributionInput['drivers'];

const contribution = {
  drivers: learningActionDeliveryDriverContributions,
} satisfies HostContributionInput;

export default contribution;
