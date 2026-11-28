// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod';
import { createContractRegistry } from '../../systems/contracts/registry.js';
import {
  canonicalEntityDefinitionSchema,
  mappingTransformDefinitionSchema,
  systemDefinitionSchema,
  systemEntityContractSchema,
} from '../../systems/contracts/schemas.js';
import type { RegistryConfiguration } from '../../systems/contracts/types.js';
import {
  ActionOperationRegistry,
  serializableActionOperationContractSchema,
} from './action-operation.js';
import type {
  ProcessReactionContext,
  ProcessReactionTrigger,
} from './process-reaction.js';
import type {
  ActionDeliveryDriver,
  ActionDeliveryDriverFactory,
} from '../../targets/action-delivery-driver.js';

const nameSchema = z.string().trim().min(1).regex(/^[A-Za-z][A-Za-z0-9_-]*$/);
const functionSchema = <T extends (...args: never[]) => unknown>() =>
  z.custom<T>((value) => typeof value === 'function', 'must be a function');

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
    connectionType: z.enum(['api', 'sqlite']),
    requiredRuntimeConfiguration: z.array(nameSchema).default([]),
    factory: functionSchema<ActionDeliveryDriverFactory>(),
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
    name: nameSchema,
    apply: functionSchema<(...args: never[]) => unknown>(),
    dependsOn: z.array(nameSchema).default([]),
  })
  .strict();

const hostContributionSchema = z
  .object({
    systems: z.array(systemDefinitionSchema).default([]),
    canonicalEntities: z.array(canonicalEntityDefinitionSchema).default([]),
    contracts: z.array(systemEntityContractSchema).default([]),
    transforms: z.array(mappingTransformDefinitionSchema).default([]),
    operations: z.array(serializableActionOperationContractSchema).default([]),
    processes: z.array(hostProcessContributionSchema).default([]),
    drivers: z.array(hostDriverContributionSchema).default([]),
    entityRepositories: z.array(hostEntityRepositoryContributionSchema).default([]),
    migrations: z.array(hostMigrationContributionSchema).default([]),
  })
  .strict();

export type HostContributionInput = z.input<typeof hostContributionSchema>;
export type HostContribution = z.output<typeof hostContributionSchema>;
export type HostProcessContribution = HostContribution['processes'][number];
export type HostDriverContribution = HostContribution['drivers'][number];
export type HostEntityRepositoryContribution =
  HostContribution['entityRepositories'][number];
export type HostMigrationContribution = HostContribution['migrations'][number];

export function defineHostContribution(
  input: HostContributionInput,
): HostContribution {
  return validateHostContribution(input);
}

export function validateHostContribution(
  contribution: HostContributionInput,
  registered?: RegistryConfiguration,
): HostContribution {
  const parsed = hostContributionSchema.parse(contribution);
  validateCapabilityNames(parsed);
  validateMigrationDependencies(parsed.migrations);
  const operationRegistry = new ActionOperationRegistry();
  for (const operation of parsed.operations) {
    operationRegistry.register(operation);
  }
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

function validateContributionReferences(
  contribution: HostContribution,
  registry: RegistryConfiguration,
): void {
  const systems = new Set(registry.systems.map((system) => system.name));
  const entities = new Set(
    registry.canonicalEntities.map((entity) => entity.name),
  );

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
}

function validateCapabilityNames(contribution: HostContribution): void {
  const names = new Set<string>();
  const capabilities = [
    ...contribution.processes,
    ...contribution.drivers,
    ...contribution.entityRepositories,
    ...contribution.migrations,
  ];

  for (const capability of capabilities) {
    if (names.has(capability.name)) {
      throw new Error(`Duplicate contribution name ${capability.name}`);
    }
    names.add(capability.name);
  }
}

function validateUniqueNames(
  contributions: readonly { readonly name: string }[],
  kind: string,
): void {
  const names = new Set<string>();
  for (const contribution of contributions) {
    if (names.has(contribution.name)) {
      throw new Error(`Duplicate ${kind} name ${contribution.name}`);
    }
    names.add(contribution.name);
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

function validateMigrationDependencies(
  migrations: readonly HostMigrationContribution[],
): void {
  validateUniqueNames(migrations, 'migration');
  const registered = new Set(migrations.map((migration) => migration.name));
  const declared = new Set<string>();

  for (const migration of migrations) {
    for (const dependency of migration.dependsOn) {
      if (!registered.has(dependency)) {
        throw new Error(
          `Migration ${migration.name} references unknown dependency ${dependency}`,
        );
      }
      if (!declared.has(dependency)) {
        throw new Error(
          `Migration ${migration.name} references dependency ${dependency} before it is declared`,
        );
      }
    }
    declared.add(migration.name);
  }
}
