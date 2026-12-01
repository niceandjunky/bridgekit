// SPDX-License-Identifier: Apache-2.0
import {
  canonicalEntityDefinitionSchema,
  mappingTransformDefinitionSchema,
  systemDefinitionSchema,
  systemEntityContractSchema,
} from './contract-schemas.js';
import type {
  CanonicalEntityDefinition,
  CanonicalFieldDefinition,
  CanonicalRelationshipDefinition,
  ContractRegistry,
  MappingTransformDefinition,
  RegistryConfiguration,
  SystemDefinition,
  SystemEntityContract,
} from './contract-types.js';

export {
  defineCanonicalEntity,
  defineMappingTransform,
  defineSystem,
  defineSystemEntityContract,
} from './contract-factories.js';
export type * from './contract-types.js';

class ValidatedContractRegistry implements ContractRegistry {
  readonly #entities = new Map<string, CanonicalEntityDefinition>();
  readonly #systems = new Map<string, SystemDefinition>();
  readonly #contracts = new Map<string, SystemEntityContract>();
  readonly #transforms = new Map<string, MappingTransformDefinition>();

  constructor(configuration: RegistryConfiguration) {
    for (const entity of configuration.canonicalEntities) {
      canonicalEntityDefinitionSchema.parse(entity);
      this.#insertUnique(this.#entities, entity.name, entity, 'canonical entity');
    }
    for (const system of configuration.systems) {
      systemDefinitionSchema.parse(system);
      this.#insertUnique(this.#systems, system.name, system, 'system');
    }
    for (const transform of configuration.transforms) {
      mappingTransformDefinitionSchema.parse(transform);
      this.#insertUnique(this.#transforms, transform.name, transform, 'mapping transform');
    }
    for (const contract of configuration.contracts) {
      systemEntityContractSchema.parse(contract);
      const key = `${contract.system}:${contract.entity}:${contract.version}`;
      this.#insertUnique(this.#contracts, key, contract, 'system entity contract version');
    }

    this.#validateReferences(configuration);
  }

  getCanonicalEntity(name: string): CanonicalEntityDefinition {
    return this.#getRequiredEntry(this.#entities, name, 'canonical entity');
  }

  getSystem(name: string): SystemDefinition {
    return this.#getRequiredEntry(this.#systems, name, 'system');
  }

  getContract(system: string, entity: string, version?: string): SystemEntityContract {
    if (version !== undefined) {
      return this.#getRequiredEntry(
        this.#contracts,
        `${system}:${entity}:${version}`,
        'system entity contract',
      );
    }

    const matches = [...this.#contracts.values()].filter(
      (contract) => contract.system === system && contract.entity === entity,
    );
    if (matches.length === 0) {
      throw new Error(`Unknown system entity contract: ${system}:${entity}`);
    }
    if (matches.length > 1) {
      throw new Error(`Ambiguous system entity contract: ${system}:${entity}; specify a version`);
    }
    return matches[0]!;
  }

  getField(entity: string, name: string): CanonicalFieldDefinition | undefined {
    for (const entityName of this.#entityLineage(entity)) {
      const field = this.getCanonicalEntity(entityName).fields.find(
        (candidate) => candidate.name === name,
      );
      if (field !== undefined) {
        return field;
      }
    }
    return undefined;
  }

  getRelationship(entity: string, name: string): CanonicalRelationshipDefinition | undefined {
    for (const entityName of this.#entityLineage(entity)) {
      const relationship = this.getCanonicalEntity(entityName).relationships.find(
        (candidate) => candidate.name === name,
      );
      if (relationship !== undefined) {
        return relationship;
      }
    }
    return undefined;
  }

  getTransform(name: string): MappingTransformDefinition {
    return this.#getRequiredEntry(this.#transforms, name, 'mapping transform');
  }

  #validateReferences(configuration: RegistryConfiguration): void {
    const tableNames = new Map<string, string>();
    const canonicalPaths = new Set<string>();

    for (const entity of configuration.canonicalEntities) {
      if (entity.parentEntity !== undefined && !this.#entities.has(entity.parentEntity)) {
        throw new Error(`${entity.name} references unknown parent entity ${entity.parentEntity}`);
      }
      if (entity.parentEntity !== undefined && this.#hasInheritanceCycle(entity)) {
        throw new Error(`canonical entity inheritance cycle involving ${entity.name}`);
      }
      const tableKey = entity.tableName.toLowerCase();
      const existingTable = tableNames.get(tableKey);
      if (existingTable !== undefined) {
        throw new Error(`physical table collision between ${existingTable} and ${entity.name}`);
      }
      tableNames.set(tableKey, entity.name);

      const fieldNames = new Set(this.#inheritedMemberNames(entity, 'field'));
      const relationshipNames = new Set(this.#inheritedMemberNames(entity, 'relationship'));
      const columnNames = new Map<string, string>();
      for (const field of entity.fields) {
        if (fieldNames.has(field.name)) {
          const kind = this.#inheritedMemberNames(entity, 'field').has(field.name)
            ? 'redefines inherited field'
            : 'duplicate field';
          throw new Error(`${kind} ${entity.name}.${field.name}`);
        }
        if (relationshipNames.has(field.name)) {
          throw new Error(`duplicate canonical member ${entity.name}.${field.name}`);
        }
        fieldNames.add(field.name);
        canonicalPaths.add(`${entity.name}.${field.name}`);
        if (field.persistence === 'persistent') {
          this.#validatePhysicalName(
            columnNames,
            field.columnName ?? field.name,
            `${entity.name}.${field.name}`,
          );
        }
        for (const system of field.authoritativeSystems) {
          if (!this.#systems.has(system)) {
            throw new Error(`${entity.name}.${field.name} references unknown authoritative System ${system}`);
          }
        }
      }

      for (const relationship of entity.relationships) {
        if (relationshipNames.has(relationship.name)) {
          const kind = this.#inheritedMemberNames(entity, 'relationship').has(relationship.name)
            ? 'redefines inherited relationship'
            : 'duplicate relationship';
          throw new Error(`${kind} ${entity.name}.${relationship.name}`);
        }
        if (fieldNames.has(relationship.name)) {
          throw new Error(`duplicate canonical member ${entity.name}.${relationship.name}`);
        }
        if (!this.#entities.has(relationship.targetEntity)) {
          throw new Error(
            `${entity.name}.${relationship.name} references unknown entity ${relationship.targetEntity}`,
          );
        }
        relationshipNames.add(relationship.name);
        canonicalPaths.add(`${entity.name}.${relationship.name}`);
        if (relationship.persistence === 'persistent') {
          this.#validatePhysicalName(
            columnNames,
            relationship.columnName ?? relationship.name,
            `${entity.name}.${relationship.name}`,
          );
        }
      }

      if (
        entity.parentEntity !== undefined &&
        !entity.relationships.some((relationship) =>
          relationship.targetEntity === entity.parentEntity,
        )
      ) {
        throw new Error(
          `${entity.name} must declare a relationship to parent entity ${entity.parentEntity}`,
        );
      }
    }

    for (const transform of configuration.transforms) {
      for (const path of [...transform.inputPaths, ...transform.outputPaths]) {
        if (!canonicalPaths.has(path)) {
          throw new Error(`mapping transform ${transform.name} references missing target ${path}`);
        }
      }
      if (transform.inverseName !== undefined && !this.#transforms.has(transform.inverseName)) {
        throw new Error(`mapping transform ${transform.name} references missing inverse ${transform.inverseName}`);
      }
      if (transform.inverseName !== undefined) {
        this.#validateReciprocalInverse(transform, this.getTransform(transform.inverseName));
      }
      if (transform.inverseOf !== undefined) {
        const forward = this.#transforms.get(transform.inverseOf);
        if (forward?.inverseName !== transform.name) {
          throw new Error(
            `mapping transform ${transform.name} must be the declared inverse of ${transform.inverseOf}`,
          );
        }
        this.#validateReciprocalInverse(forward, transform);
      }
    }

    const physicalContracts = new Map<string, string>();
    const contractNames = new Set<string>();
    for (const contract of configuration.contracts) {
      const versionedName = `${contract.name}:${contract.version}`;
      if (contractNames.has(versionedName)) {
        throw new Error(`duplicate contract name ${contract.name}`);
      }
      contractNames.add(versionedName);

      if (!this.#systems.has(contract.system)) {
        throw new Error(`contract ${contract.name} references unknown System ${contract.system}`);
      }
      if (!this.#entities.has(contract.entity)) {
        throw new Error(`contract ${contract.name} references unknown entity ${contract.entity}`);
      }
      if (contract.physicalName !== undefined) {
        const key = `${contract.system}:${contract.version}:${contract.physicalName}`;
        this.#validatePhysicalName(physicalContracts, key, contract.name);
      }

      const localNames = new Set<string>();
      const memberNames = new Set<string>();
      for (const field of contract.fields) {
        if (memberNames.has(field.name)) {
          throw new Error(`duplicate contract member ${contract.name}.${field.name}`);
        }
        memberNames.add(field.name);
        if (localNames.has(field.localPath)) {
          throw new Error(`physical local path collision at ${contract.name}:${field.localPath}`);
        }
        localNames.add(field.localPath);
        if (field.correspondence === 'direct') {
          this.#validateCanonicalPath(contract, field.canonicalPath, 'field');
        }
        if (field.correspondence === 'transform') {
          for (const canonicalPath of field.canonicalPaths) {
            this.#validateCanonicalPath(contract, canonicalPath, 'field');
          }
          if (!this.#transforms.has(field.transform)) {
            throw new Error(`${contract.name} references missing transform ${field.transform}`);
          }
          this.#validateTransformTargets(
            this.getTransform(field.transform),
            field.canonicalPaths,
            field.direction,
          );
        }
        this.#validateDirection(contract, field.direction);
      }
      for (const relationship of contract.relationships) {
        if (memberNames.has(relationship.name)) {
          throw new Error(`duplicate contract member ${contract.name}.${relationship.name}`);
        }
        memberNames.add(relationship.name);
        if (localNames.has(relationship.localPath)) {
          throw new Error(`physical local path collision at ${contract.name}:${relationship.localPath}`);
        }
        localNames.add(relationship.localPath);
        this.#validateCanonicalPath(contract, relationship.canonicalRelationship, 'relationship');
        this.#validateDirection(contract, relationship.direction);
      }
    }
  }

  #validateDirection(contract: SystemEntityContract, direction: string): void {
    const system = this.getSystem(contract.system);
    const possible =
      system.role === 'bidirectional' ||
      (system.role === 'source' && direction === 'inbound') ||
      (system.role === 'destination' && direction === 'outbound');
    if (!possible) {
      throw new Error(
        `impossible mapping direction ${direction} for ${system.role} System ${system.name}`,
      );
    }
  }

  #validateTransformTargets(
    transform: MappingTransformDefinition,
    canonicalPaths: readonly string[],
    direction: 'inbound' | 'outbound' | 'bidirectional',
  ): void {
    const expectedPaths =
      direction === 'inbound'
        ? transform.outputPaths
        : direction === 'outbound'
          ? transform.inputPaths
          : this.#samePaths(transform.inputPaths, transform.outputPaths)
            ? transform.inputPaths
            : [];
    if (
      canonicalPaths.length !== expectedPaths.length ||
      !canonicalPaths.every((path, index) => path === expectedPaths[index])
    ) {
      throw new Error(
        `transform ${transform.name} does not target the complete canonical path set ` +
          `[${canonicalPaths.join(', ')}] for ${direction} mapping`,
      );
    }
  }

  #validateCanonicalPath(
    contract: SystemEntityContract,
    path: string,
    kind: 'field' | 'relationship',
  ): void {
    const separator = path.indexOf('.');
    const entityName = separator < 0 ? path : path.slice(0, separator);
    const memberName = separator < 0 ? '' : path.slice(separator + 1);
    const entity = this.#entities.get(entityName);
    const belongsToEntity = entity !== undefined && this.#entityLineage(contract.entity).has(entityName);
    const memberExists =
      kind === 'field'
        ? entity?.fields.some((field) => field.name === memberName)
        : entity?.relationships.some((relationship) => relationship.name === memberName);

    if (!belongsToEntity || !memberExists) {
      throw new Error(`${contract.name} has invalid canonical ${kind} path ${path}`);
    }
  }

  #entityLineage(name: string): Set<string> {
    const lineage = new Set<string>();
    let current: CanonicalEntityDefinition | undefined = this.#entities.get(name);
    while (current !== undefined && !lineage.has(current.name)) {
      lineage.add(current.name);
      current = current.parentEntity === undefined ? undefined : this.#entities.get(current.parentEntity);
    }
    return lineage;
  }

  #hasInheritanceCycle(entity: CanonicalEntityDefinition): boolean {
    const visited = new Set([entity.name]);
    let parent = entity.parentEntity;
    while (parent !== undefined) {
      if (visited.has(parent)) {
        return true;
      }
      visited.add(parent);
      parent = this.#entities.get(parent)?.parentEntity;
    }
    return false;
  }

  #inheritedMemberNames(
    entity: CanonicalEntityDefinition,
    kind: 'field' | 'relationship',
  ): Set<string> {
    const names = new Set<string>();
    let parentName = entity.parentEntity;
    const visited = new Set<string>();
    while (parentName !== undefined && !visited.has(parentName)) {
      visited.add(parentName);
      const parent = this.#entities.get(parentName);
      if (parent === undefined) {
        break;
      }
      const members = kind === 'field' ? parent.fields : parent.relationships;
      for (const member of members) {
        names.add(member.name);
      }
      parentName = parent.parentEntity;
    }
    return names;
  }

  #validateReciprocalInverse(
    forward: MappingTransformDefinition,
    inverse: MappingTransformDefinition,
  ): void {
    const reciprocal =
      inverse.inverseOf === forward.name &&
      forward.inverseName === inverse.name &&
      this.#samePaths(forward.inputPaths, inverse.outputPaths) &&
      this.#samePaths(forward.outputPaths, inverse.inputPaths);
    if (!reciprocal) {
      throw new Error(`mapping transforms ${forward.name} and ${inverse.name} lack reciprocal inverse behavior`);
    }
  }

  #samePaths(left: readonly string[], right: readonly string[]): boolean {
    return left.length === right.length && left.every((path, index) => path === right[index]);
  }

  #insertUnique<T>(map: Map<string, T>, key: string, value: T, kind: string): void {
    if (map.has(key)) {
      throw new Error(`duplicate ${kind} ${key}`);
    }
    map.set(key, value);
  }

  #getRequiredEntry<T>(map: Map<string, T>, key: string, kind: string): T {
    const value = map.get(key);
    if (value === undefined) {
      throw new Error(`Unknown ${kind}: ${key}`);
    }
    return value;
  }

  #validatePhysicalName(names: Map<string, string>, name: string, owner: string): void {
    const key = name.toLowerCase();
    const existing = names.get(key);
    if (existing !== undefined) {
      throw new Error(`physical-name collision between ${existing} and ${owner}`);
    }
    names.set(key, owner);
  }
}

export function createContractRegistry(configuration: RegistryConfiguration): ContractRegistry {
  return new ValidatedContractRegistry(configuration);
}
