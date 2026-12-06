// SPDX-License-Identifier: Apache-2.0
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  defineEngineConfiguration,
  defineHostContribution,
  type EngineConfiguration,
} from '@niceandjunky/bridgekit-engine';
import { organisationEntityDefinition } from './entities/organisation.js';
import { personEntityDefinition } from './entities/person.js';
import { blankEntityPersistence } from './persistence.js';
import { envSchema } from './env.js';

export { blankEntityPersistence } from './persistence.js';
export { envSchema } from './env.js';
export type {
  CanonicalOrganisation,
  CanonicalPerson,
  OrganisationProjection,
  PersonProjection,
} from './persistence.js';

export const blankContribution = defineHostContribution({
  systems: [],
  canonicalEntities: [
    organisationEntityDefinition,
    personEntityDefinition,
  ],
  contracts: [],
  transforms: [],
  operations: [],
  processes: [],
  drivers: [],
  entityRepositories: [...blankEntityPersistence.repositories],
  migrations: blankEntityPersistence.migrations.map((migration) => ({
    ...migration,
    dependsOn: [...migration.dependsOn],
  })),
  materializers: [],
  mappingSystemIds: {},
  syncSchedules: [],
});

export default blankContribution;

export function createBlankEngineConfiguration(
  environment: Readonly<Record<string, string | undefined>> = process.env,
): EngineConfiguration {
  const env = envSchema.parse(environment);
  const connectionString = env.APP_CONNECTION_STRING === ':memory:'
    ? env.APP_CONNECTION_STRING
    : path.resolve(process.cwd(), env.APP_CONNECTION_STRING);
  const modulePath = fileURLToPath(import.meta.url);
  const contributionPath = path.extname(modulePath) === '.ts'
    ? path.resolve(path.dirname(modulePath), '../dist/index.js')
    : modulePath;

  return defineEngineConfiguration({
    runtimeEnvironment: env.NODE_ENV,
    policy: {
      role: 'all',
      processingIntervalSeconds: env.PROCESSING_INTERVAL_SECONDS,
      triggerProcessingMaxAttempts:
        env.TRIGGER_PROCESSING_MAX_ATTEMPTS,
      actionDeliveryMaxAttempts: env.ACTION_DELIVERY_MAX_ATTEMPTS,
      stuckThresholdSeconds: env.STUCK_THRESHOLD_SECONDS,
      cleanupIntervalSeconds: env.CLEANUP_INTERVAL_SECONDS,
      retentionDays: env.RETENTION_DAYS,
      syncLogRetentionDays: env.SYNC_LOG_RETENTION_DAYS,
      mockOutbound: env.MOCK_OUTBOUND === 'true',
    },
    appDatabase: {
      type: 'sqlite',
      connectionString,
    },
    systemConnections: {},
    integration: {
      contributionModule: pathToFileURL(contributionPath).href,
      systems: [],
      canonicalEntities: [],
      contracts: [],
      transforms: [],
      mappingSystemIds: {},
    },
  });
}
