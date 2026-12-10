// SPDX-License-Identifier: Apache-2.0
import { defineHostContribution } from '@niceandjunky/bridgekit-engine';

const contribution = defineHostContribution({
  systems: [{
    name: 'database-destination',
    label: 'Database Destination',
    role: 'destination',
  }],
  syncBootstrapProcessModule: import.meta.url,
  syncProcessModule: import.meta.url,
  drivers: [{
    name: 'database-destination-postgres',
    system: 'database-destination',
    connectionType: 'postgres',
    requiredRuntimeConfiguration: ['connectionString'],
    factory: ({ connection, databaseSession, mockOutbound }) => {
      if (connection.type !== 'postgres') {
        throw new Error('Database Destination requires PostgreSQL');
      }
      if (!mockOutbound && databaseSession === undefined) {
        throw new Error('Database Destination requires a Database Session');
      }
      return {
        deliver: async () => ({
          status: 'success',
          externalId: 'database-destination-1',
        }),
      };
    },
  }],
});

export async function processSyncBootstrap(): Promise<void> {}

export async function processSyncClaim(): Promise<undefined> {
  return undefined;
}

export default contribution;
