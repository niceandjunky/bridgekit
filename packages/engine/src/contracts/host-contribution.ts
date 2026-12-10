// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod';
import { createContractRegistry } from './contract-registry.js';
import {
  canonicalEntityDefinitionSchema,
  mappingTransformDefinitionSchema,
  systemDefinitionSchema,
  systemEntityContractSchema,
} from './contract-schemas.js';
import type { RegistryConfiguration } from './contract-types.js';
import {
  ActionOperationRegistry,
  registerActionOperationContributions,
  serializableActionOperationContractSchema,
} from './action-operation.js';
import type {
  ProcessReactionContext,
  ProcessReactionTrigger,
} from './process-reaction.js';
import type {
  ActionDeliveryDriver,
  ActionDeliveryDriverFactory,
} from './action-delivery-driver.js';
import {
  createAsyncEntityPersistenceContribution,
  type EntityMaterializer,
  type AsyncEntityPersistenceContribution,
  type AsyncEntityPersistenceDatabase,
} from './entity-persistence.js';
import { functionSchema } from './schema-helpers.js';
import { syncScheduleDefinitionSchema } from './sync-schedule.js';
import type {
  SyncPersistenceContributionsFactory,
} from './sync-persistence.js';

export * from './contract-registry.js';
export * from './contract-schemas.js';

const nameSchema = z.string().trim().min(1).regex(/^[A-Za-z][A-Za-z0-9_-]*$/);

export interface HostProcess {
  prepare(
    trigger: ProcessReactionTrigger,
    context: ProcessReactionContext,
  ): unknown;
  transform(
    trigger: ProcessReactionTrigger,
    prepared: unknown,
    context: ProcessReactionContext,
  ): unknown;
}

export type HostDriver = ActionDeliveryDriver;

export type HostEntityRepository = object;

function hasMethod(value: unknown, name: string): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as Record<string, unknown>)[name] === 'function'
  );
}

const hostProcessSchema = z.custom<HostProcess>(
  (value) =>
    hasMethod(value, 'prepare') &&
    hasMethod(value, 'transform'),
  'process must provide prepare and transform functions',
);

const hostEntityRepositorySchema = z.custom<HostEntityRepository>(
  hasCallableCapability,
  'repository must provide at least one callable capability',
);

const hostProcessContributionSchema = z
  .object({
    name: nameSchema,
    sourceSystem: nameSchema,
    event: nameSchema,
    targetSystem: nameSchema.optional(),
    entity: nameSchema.optional(),
    process: hostProcessSchema,
  })
  .strict();

const hostDriverContributionSchema = z
  .object({
    name: nameSchema,
    system: nameSchema,
    connectionType: z.enum([
      'api',
      'sqlite',
      'mysql',
      'mariadb',
      'postgres',
    ]),
    requiredRuntimeConfiguration: z.array(nameSchema).default([]),
    factory: functionSchema<ActionDeliveryDriverFactory>('must be a function'),
  })
  .strict();

const hostEntityRepositoryContributionSchema = z
  .object({
    name: nameSchema,
    entity: nameSchema,
    repository: hostEntityRepositorySchema,
  })
  .strict();

const hostMigrationContributionSchema = z
  .object({
    version: z.number().int().positive().optional(),
    name: nameSchema,
    apply: functionSchema<
      (database: AsyncEntityPersistenceDatabase) => unknown | Promise<unknown>
    >('must be a function'),
    dependsOn: z.array(nameSchema).default([]),
    adoptedEngineVersion: z.number().int().positive().optional(),
    validate: functionSchema<
      (
        database: AsyncEntityPersistenceDatabase,
        registry: unknown,
      ) => void | Promise<void>
    >('must be a function').optional(),
  })
  .strict();

const hostEntityMaterializerContributionSchema = z
  .object({
    name: nameSchema,
    entity: nameSchema,
    entityId: nameSchema,
    materialize: functionSchema<EntityMaterializer['materialize']>(
      'must be a function',
    ),
  })
  .strict();

const hostContributionSchema = z
  .object({
    systems: z.array(systemDefinitionSchema).readonly().default([]),
    canonicalEntities: z.array(canonicalEntityDefinitionSchema)
      .readonly()
      .default([]),
    contracts: z.array(systemEntityContractSchema).readonly().default([]),
    transforms: z.array(mappingTransformDefinitionSchema).readonly().default([]),
    operations: z.array(serializableActionOperationContractSchema)
      .readonly()
      .default([]),
    processes: z.array(hostProcessContributionSchema).readonly().default([]),
    drivers: z.array(hostDriverContributionSchema).readonly().default([]),
    entityRepositories: z.array(hostEntityRepositoryContributionSchema)
      .readonly()
      .default([]),
    migrations: z.array(hostMigrationContributionSchema).readonly().default([]),
    materializers: z.array(hostEntityMaterializerContributionSchema)
      .readonly()
      .default([]),
    contributionModule: z.string().trim().min(1).optional(),
    syncBootstrapProcessModule: z.string().trim().min(1).optional(),
    syncProcessModule: z.string().trim().min(1).optional(),
    syncSchedules: z.array(syncScheduleDefinitionSchema).readonly().optional(),
    syncPersistenceContributions:
      functionSchema<SyncPersistenceContributionsFactory>(
        'must be a function',
      ).optional(),
    mappingSystemIds: z.record(nameSchema, nameSchema).default({}),
  })
  .strict();

export type HostContributionInput = z.input<typeof hostContributionSchema>;
export type HostContribution = z.output<typeof hostContributionSchema>;
export type IntegrationDefinitionInput = HostContributionInput;
export type IntegrationDefinition = HostContribution;
export type HostProcessContribution = HostContribution['processes'][number];
export type HostDriverContribution = HostContribution['drivers'][number];
export type HostEntityRepositoryContribution =
  HostContribution['entityRepositories'][number];
export type HostMigrationContribution = HostContribution['migrations'][number];
export type HostEntityMaterializerContribution =
  HostContribution['materializers'][number];

export function defineHostContribution(
  input: HostContributionInput,
): HostContribution {
  return validateHostContribution(input);
}

export function defineIntegrationDefinition(
  input: IntegrationDefinitionInput,
): IntegrationDefinition {
  return defineHostContribution(input);
}

export function validateHostContribution(
  contribution: HostContributionInput,
  registered?: RegistryConfiguration,
): HostContribution {
  const parsed = hostContributionSchema.parse(contribution);
  validateCapabilityNames(parsed);
  createAsyncEntityPersistenceContribution({
    migrations: parsed.migrations,
    repositories: parsed.entityRepositories,
    materializers: parsed.materializers,
    mappingSystemIds: parsed.mappingSystemIds,
  });
  const operationRegistry = new ActionOperationRegistry();
  registerActionOperationContributions(operationRegistry, parsed.operations);
  const registry = {
    systems: [...(registered?.systems ?? []), ...parsed.systems],
    canonicalEntities: [
      ...(registered?.canonicalEntities ?? []),
      ...parsed.canonicalEntities,
    ],
    contracts: [...(registered?.contracts ?? []), ...parsed.contracts],
    transforms: [...(registered?.transforms ?? []), ...parsed.transforms],
  } satisfies RegistryConfiguration;
  validateContributionReferences(parsed, registry);
  createContractRegistry(registry);
  return parsed;
}

export function validateHostDriverContributions(
  contribution: unknown,
): readonly HostDriverContribution[] {
  return z.object({
    drivers: z.array(hostDriverContributionSchema),
  }).parse(contribution).drivers;
}

export function getEntityPersistenceContribution(
  contribution: HostContribution,
): AsyncEntityPersistenceContribution {
  return createAsyncEntityPersistenceContribution({
    migrations: contribution.migrations,
    repositories: contribution.entityRepositories,
    materializers: contribution.materializers,
    mappingSystemIds: contribution.mappingSystemIds,
  });
}

export function getSyncPersistenceContributionsFactory(
  contribution: HostContribution,
): SyncPersistenceContributionsFactory | undefined {
  return contribution.syncPersistenceContributions;
}

function validateContributionReferences(
  contribution: HostContribution,
  registry: RegistryConfiguration,
): void {
  const systems = new Set(registry.systems.map((system) => system.name));
  const entities = new Set(
    registry.canonicalEntities.map((entity) => entity.name),
  );
  if (registry.systems.some(({ name }) => name.toLowerCase() === 'app')) {
    throw new Error(
      'APP is a platform-owned canonical projection, not a System',
    );
  }

  for (const process of contribution.processes) {
    if (!systems.has(process.sourceSystem)) {
      throw new Error(
        `Process ${process.name} references unknown source System ${process.sourceSystem}`,
      );
    }
    if (
      process.targetSystem !== undefined &&
      !systems.has(process.targetSystem)
    ) {
      throw new Error(
        `Process ${process.name} references unknown target System ${process.targetSystem}`,
      );
    }
    if (process.entity !== undefined && !entities.has(process.entity)) {
      throw new Error(
        `Process ${process.name} references unknown entity ${process.entity}`,
      );
    }
  }
  for (const driver of contribution.drivers) {
    if (!systems.has(driver.system)) {
      throw new Error(
        `Driver ${driver.name} references unknown System ${driver.system}`,
      );
    }
  }
  for (const repository of contribution.entityRepositories) {
    if (!entities.has(repository.entity)) {
      throw new Error(
        `Entity repository ${repository.name} references unknown entity ${repository.entity}`,
      );
    }
  }
  for (const materializer of contribution.materializers) {
    if (!entities.has(materializer.entity)) {
      throw new Error(
        `Entity materializer ${materializer.name} references unknown entity ${materializer.entity}`,
      );
    }
  }
  for (const schedule of contribution.syncSchedules ?? []) {
    if (!systems.has(schedule.sourceSystem)) {
      throw new Error(
        `Sync schedule ${schedule.processName} references unknown source System ${schedule.sourceSystem}`,
      );
    }
  }
  for (const system of Object.keys(contribution.mappingSystemIds)) {
    if (!systems.has(system)) {
      throw new Error(
        `Mapping System ID ${system} references unknown System ${system}`,
      );
    }
  }
}

function validateCapabilityNames(contribution: HostContribution): void {
  const names = new Set<string>();
  const capabilities = [
    ...contribution.processes,
    ...contribution.drivers,
    ...contribution.entityRepositories,
    ...contribution.migrations,
    ...contribution.materializers,
    ...(contribution.syncSchedules ?? []).map(({ processName }) => ({
      name: processName,
    })),
  ];

  for (const capability of capabilities) {
    if (names.has(capability.name)) {
      throw new Error(`Duplicate contribution name ${capability.name}`);
    }
    names.add(capability.name);
  }
}

function hasCallableCapability(value: unknown): value is object {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }

  let current: object | null = value;
  while (current !== null && current !== Object.prototype) {
    const hasCallableProperty = Object.getOwnPropertyNames(current).some(
      (name) =>
        name !== 'constructor' &&
        typeof Reflect.get(current!, name) === 'function',
    );
    if (hasCallableProperty) {
      return true;
    }
    current = Object.getPrototypeOf(current);
  }
  return false;
}
