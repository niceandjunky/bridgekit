// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod';
import { createContractRegistry } from '../../systems/contracts/registry.js';
import {
  canonicalEntityDefinitionSchema,
  mappingTransformDefinitionSchema,
  systemDefinitionSchema,
  systemEntityContractSchema,
} from '../../systems/contracts/schemas.js';

const nameSchema = z.string().trim().min(1).regex(/^[A-Za-z][A-Za-z0-9_-]*$/);
const functionSchema = <T extends (...args: never[]) => unknown>() =>
  z.custom<T>((value) => typeof value === 'function', 'must be a function');

export interface HostProcess {
  prepare(...args: never[]): unknown;
  transform(...args: never[]): unknown;
}

export interface HostDriver {
  deliver(...args: never[]): unknown;
}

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

const hostDriverSchema = z.custom<HostDriver>(
  (value) => hasMethod(value, 'deliver'),
  'driver must provide a deliver function',
);

const hostEntityRepositorySchema = z.custom<HostEntityRepository>(
  (value) => typeof value === 'object' && value !== null,
  'repository must be an object',
);

const hostProcessContributionSchema = z
  .object({
    name: nameSchema,
    sourceSystem: nameSchema,
    event: nameSchema,
    targetSystem: nameSchema.optional(),
    entity: nameSchema.optional(),
    process: hostProcessSchema,
    dependsOn: z.array(nameSchema).default([]),
  })
  .strict();

const hostDriverContributionSchema = z
  .object({
    name: nameSchema,
    system: nameSchema,
    connectionType: z.enum(['api', 'sqlite']),
    driver: hostDriverSchema,
    dependsOn: z.array(nameSchema).default([]),
  })
  .strict();

const hostEntityRepositoryContributionSchema = z
  .object({
    name: nameSchema,
    entity: nameSchema,
    repository: hostEntityRepositorySchema,
    dependsOn: z.array(nameSchema).default([]),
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
): HostContribution {
  const parsed = hostContributionSchema.parse(contribution);
  validateUniqueNames(parsed.processes, 'process');
  validateUniqueNames(parsed.drivers, 'driver');
  validateUniqueNames(parsed.entityRepositories, 'entity repository');
  validateMigrationDependencies(parsed.migrations);
  validateContributionReferences(parsed);
  validateCapabilityDependencies(parsed);
  createContractRegistry({
    systems: parsed.systems,
    canonicalEntities: parsed.canonicalEntities,
    contracts: parsed.contracts,
    transforms: parsed.transforms,
  });
  return parsed;
}

function validateContributionReferences(
  contribution: HostContribution,
): void {
  const systems = new Set(contribution.systems.map((system) => system.name));
  const entities = new Set(
    contribution.canonicalEntities.map((entity) => entity.name),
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

function validateCapabilityDependencies(
  contribution: HostContribution,
): void {
  const registered = new Set([
    ...contribution.systems.map(({ name }) => name),
    ...contribution.canonicalEntities.map(({ name }) => name),
    ...contribution.contracts.map(({ name }) => name),
    ...contribution.transforms.map(({ name }) => name),
    ...contribution.processes.map(({ name }) => name),
    ...contribution.drivers.map(({ name }) => name),
    ...contribution.entityRepositories.map(({ name }) => name),
    ...contribution.migrations.map(({ name }) => name),
  ]);
  const capabilities = [
    ['Process', contribution.processes],
    ['Driver', contribution.drivers],
    ['Entity repository', contribution.entityRepositories],
  ] as const;

  for (const [kind, entries] of capabilities) {
    for (const entry of entries) {
      for (const dependency of entry.dependsOn) {
        if (!registered.has(dependency)) {
          throw new Error(
            `${kind} ${entry.name} references unknown dependency ${dependency}`,
          );
        }
      }
    }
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
