// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod';
import type {
  SystemConnection,
  SystemConnections,
} from './contracts/action-delivery-driver.js';
import {
  defineIntegrationDefinition,
  type IntegrationDefinition,
  type IntegrationDefinitionInput,
} from './contracts/host-contribution.js';

const positiveIntegerSchema = z.number().int().positive();
const nameSchema = z.string().trim().min(1).regex(/^[A-Za-z][A-Za-z0-9_-]*$/);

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

const appDatabaseConfigurationSchema = z.object({
  type: z.literal('sqlite'),
  connectionString: z.string().trim().min(1),
}).strict();

const systemConnectionSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('sqlite'),
    connectionString: z.string().trim().min(1),
  }).strict(),
  z.object({
    type: z.literal('api'),
    apiUrl: z.url(),
    apiToken: z.string().min(1),
  }).strict(),
]);

const engineConfigurationSchema = z.object({
  policy: engineRuntimePolicySchema,
  appDatabase: appDatabaseConfigurationSchema,
  systemConnections: z.record(nameSchema, systemConnectionSchema),
  integration: z.custom<IntegrationDefinitionInput>(() => true),
}).strict();

export type EngineRuntimePolicy = z.output<typeof engineRuntimePolicySchema>;
export type AppDatabaseConfiguration = z.output<
  typeof appDatabaseConfigurationSchema
>;
export type EngineConfigurationInput = z.input<
  typeof engineConfigurationSchema
>;

export interface EngineConfiguration {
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
  const integration = defineIntegrationDefinition(parsed.integration);
  validateConnectionReferences(parsed.systemConnections, integration);
  return {
    ...parsed,
    integration,
  };
}

function validateConnectionReferences(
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
