// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod';
import type {
  SystemConnection,
  SystemConnections,
} from './contracts/action-delivery-driver.js';
import {
  databaseSystemConnectionSchema,
  systemConnectionSchema,
} from './contracts/action-delivery-driver.js';
import {
  defineIntegrationDefinition,
  type IntegrationDefinition,
  type IntegrationDefinitionInput,
} from './contracts/host-contribution.js';

const positiveIntegerSchema = z.number().int().positive();
const nameSchema = z.string().trim().min(1).regex(/^[A-Za-z][A-Za-z0-9_-]*$/);
const runtimeEnvironmentSchema = z.enum([
  'development',
  'production',
  'test',
]).default('development');

const engineRuntimePolicySchema = z.object({
  role: z.enum(['all', 'http', 'workers']).default('all'),
  processingIntervalSeconds: positiveIntegerSchema,
  triggerProcessingMaxAttempts: positiveIntegerSchema,
  actionDeliveryMaxAttempts: positiveIntegerSchema,
  stuckThresholdSeconds: positiveIntegerSchema,
  cleanupIntervalSeconds: positiveIntegerSchema,
  retentionDays: positiveIntegerSchema,
  syncLogRetentionDays: positiveIntegerSchema,
  mockOutbound: z.boolean(),
}).strict();

const appDatabaseConfigurationSchema = databaseSystemConnectionSchema;

const mappingSystemIdsSchema = z.record(nameSchema, nameSchema);

type CallbackContribution =
  | 'processes'
  | 'drivers'
  | 'entityRepositories'
  | 'migrations'
  | 'materializers'
  | 'syncPersistenceContributions';

export type SerializableIntegrationDefinitionInput =
  & Omit<IntegrationDefinitionInput, CallbackContribution>
  & Partial<Record<CallbackContribution, never>>;

const engineConfigurationSchema = z.object({
  runtimeEnvironment: runtimeEnvironmentSchema,
  policy: engineRuntimePolicySchema,
  appDatabase: appDatabaseConfigurationSchema,
  systemConnections: z.record(nameSchema, systemConnectionSchema),
  integration: z.custom<SerializableIntegrationDefinitionInput>(() => true),
}).strict();

export type EngineRuntimePolicy = z.output<typeof engineRuntimePolicySchema>;
export type EngineRuntimeEnvironment = z.output<
  typeof runtimeEnvironmentSchema
>;
export type AppDatabaseConfiguration = z.output<
  typeof appDatabaseConfigurationSchema
>;
export type EngineConfigurationInput = z.input<
  typeof engineConfigurationSchema
>;

export interface EngineConfiguration {
  runtimeEnvironment: EngineRuntimeEnvironment;
  policy: EngineRuntimePolicy;
  appDatabase: AppDatabaseConfiguration;
  systemConnections: SystemConnections;
  integration: IntegrationDefinition;
}

export function defineEngineConfiguration(
  input: EngineConfigurationInput,
): EngineConfiguration {
  return validateEngineConfiguration(input);
}

export function validateEngineConfiguration(
  input: EngineConfigurationInput,
): EngineConfiguration {
  const parsed = engineConfigurationSchema.parse(input);
  assertSerializable(parsed, 'configuration');
  const configuredMappingSystemIds =
    mappingSystemIdsSchema.parse(parsed.integration.mappingSystemIds ?? {});
  const integration = defineIntegrationDefinition(
    parsed.integration.contributionModule === undefined
      ? parsed.integration
      : {
          ...parsed.integration,
          mappingSystemIds: {},
        },
  );
  if (integration.contributionModule !== undefined) {
    integration.mappingSystemIds = configuredMappingSystemIds;
  }
  if (integration.contributionModule === undefined) {
    validateEngineConnectionReferences(
      parsed.systemConnections,
      integration,
    );
  }
  if (
    integration.syncSchedules?.length
    && (
      integration.syncBootstrapProcessModule === undefined
      || integration.syncProcessModule === undefined
    )
  ) {
    throw new Error(
      'Integration Definition schedules require syncBootstrapProcessModule and syncProcessModule',
    );
  }
  const configuration: EngineConfiguration = {
    ...parsed,
    integration,
  };
  protectConfigurationDiagnostics(configuration);
  return configuration;
}

export function validateEngineConnectionReferences(
  systemConnections: Readonly<Record<string, SystemConnection>>,
  integration: IntegrationDefinition,
): void {
  const systems = new Set(integration.systems.map(({ name }) => name));
  for (const system of Object.keys(systemConnections)) {
    if (!systems.has(system)) {
      throw new Error(
        `System Connection ${system} references unknown System ${system}`,
      );
    }
  }
}

function assertSerializable(
  value: unknown,
  path: string,
  ancestors = new Set<object>(),
): void {
  if (
    value === undefined
    || (
      typeof value === 'number'
      && !Number.isFinite(value)
    )
    || typeof value === 'function'
    || typeof value === 'symbol'
    || typeof value === 'bigint'
  ) {
    throw new Error(`${path} must contain only serializable data`);
  }
  if (typeof value !== 'object' || value === null) {
    return;
  }
  const prototype = Object.getPrototypeOf(value);
  if (
    !Array.isArray(value)
    && prototype !== Object.prototype
    && prototype !== null
  ) {
    throw new Error(`${path} must contain only plain data objects`);
  }
  if (ancestors.has(value)) {
    throw new Error(`${path} must not contain circular references`);
  }
  ancestors.add(value);
  for (const [key, nested] of Object.entries(value)) {
    assertSerializable(nested, `${path}.${key}`, ancestors);
  }
  ancestors.delete(value);
}

function protectConfigurationDiagnostics(
  configuration: EngineConfiguration,
): void {
  protectConnectionDiagnostics(configuration.appDatabase);
  for (const connection of Object.values(configuration.systemConnections)) {
    protectConnectionDiagnostics(connection);
  }
}

function protectConnectionDiagnostics(
  connection: SystemConnection,
): void {
  const diagnostic = 'connectionString' in connection
    ? {
        ...connection,
        connectionString: connection.type === 'sqlite'
          ? connection.connectionString
          : redactConnectionString(connection.connectionString),
      }
    : {
        ...connection,
        apiToken: '[REDACTED]',
      };
  Object.defineProperties(connection, {
    toJSON: {
      enumerable: false,
      value: () => diagnostic,
    },
    [Symbol.for('nodejs.util.inspect.custom')]: {
      enumerable: false,
      value: () => diagnostic,
    },
  });
}

function redactConnectionString(connectionString: string): string {
  try {
    const parsed = new URL(connectionString);
    if (parsed.username.length > 0) parsed.username = '[REDACTED]';
    if (parsed.password.length > 0) parsed.password = '[REDACTED]';
    return parsed.toString();
  } catch {
    return '[REDACTED]';
  }
}
