import { describe, expect, it } from 'vitest';
import {
  createContractRegistry,
  defineCanonicalEntity,
  defineMappingTransform,
  defineSystem,
  defineSystemEntityContract,
} from './registry';
import type { RegistryConfiguration } from './registry';

describe('contract registry', () => {
  it('constructs validated definitions and resolves them through public lookups', () => {
    const person = defineCanonicalEntity({
      name: 'Person',
      tableName: 'people',
      fields: [
        { name: 'firstName', type: 'string', persistence: 'transient' },
        { name: 'lastName', type: 'string', persistence: 'transient' },
        {
          name: 'email',
          type: 'string',
          persistence: 'persistent',
          columnName: 'email_normalised',
          matchingRole: 'full',
          normalisation: 'trim-lowercase',
          authoritativeSystems: ['hr'],
        },
        { name: 'displayName', type: 'string', persistence: 'transient' },
      ],
      relationships: [
        {
          name: 'manager',
          targetEntity: 'Person',
          cardinality: 'one-to-one',
        },
      ],
    });
    const employee = defineCanonicalEntity({
      name: 'Employee',
      parentEntity: 'Person',
      tableName: 'employees',
      fields: [{ name: 'employeeNumber', type: 'string', persistence: 'persistent' }],
      relationships: [],
    });
    const hr = defineSystem({ name: 'hr', label: 'Human Resources', role: 'bidirectional' });
    const displayName = defineMappingTransform({
      name: 'display-name',
      cardinality: 'many-to-one',
      inputPaths: ['Person.firstName', 'Person.lastName'],
      outputPaths: ['Person.displayName'],
      lossless: false,
      inverseName: 'display-name-inverse',
    });
    const displayNameInverse = defineMappingTransform({
      name: 'display-name-inverse',
      cardinality: 'one-to-many',
      inputPaths: ['Person.displayName'],
      outputPaths: ['Person.firstName', 'Person.lastName'],
      lossless: false,
      inverseOf: 'display-name',
    });
    const contract = defineSystemEntityContract({
      name: 'hr-employee',
      version: '1.0.0',
      system: 'hr',
      entity: 'Employee',
      physicalName: 'employees',
      fields: [
        {
          name: 'employeeNumber',
          localPath: 'employment.number',
          canonicalPath: 'Employee.employeeNumber',
          direction: 'bidirectional',
          correspondence: 'direct',
          required: true,
        },
        {
          name: 'email',
          localPath: 'profile.contact.email',
          canonicalPath: 'Person.email',
          direction: 'inbound',
          correspondence: 'direct',
          required: false,
        },
        {
          name: 'displayName',
          localPath: 'profile.display_name',
          canonicalPath: 'Person.displayName',
          direction: 'inbound',
          correspondence: 'transform',
          required: false,
          transform: 'display-name',
        },
      ],
      relationships: [
        {
          name: 'manager',
          localPath: 'employment.manager_id',
          canonicalRelationship: 'Person.manager',
          direction: 'bidirectional',
          required: false,
        },
      ],
    });

    const registry = createContractRegistry({
      canonicalEntities: [person, employee],
      systems: [hr],
      transforms: [displayName, displayNameInverse],
      contracts: [contract],
    });

    expect(registry.getCanonicalEntity('Person')).toBe(person);
    expect(registry.getSystem('hr')).toBe(hr);
    expect(registry.getContract('hr', 'Employee', '1.0.0')).toBe(contract);
    expect(registry.getField('Person', 'email')?.name).toBe('email');
    expect(registry.getField('Employee', 'email')?.name).toBe('email');
    expect(registry.getRelationship('Person', 'manager')?.targetEntity).toBe('Person');
    expect(registry.getTransform('display-name')).toBe(displayName);
  });

  it('accepts nested ignored fields without requiring a canonical target', () => {
    const configuration = validConfiguration();
    const contract = defineSystemEntityContract({
      ...configuration.contracts[0],
      fields: [
        ...configuration.contracts[0]!.fields,
        {
          name: 'legacyIdentifier',
          localPath: 'legacy.metadata.identifier',
          direction: 'inbound',
          correspondence: 'ignored',
          required: false,
          ignoreReason: 'legacy data is not transferred',
        },
      ],
    });

    expect(() =>
      createContractRegistry({ ...configuration, contracts: [contract] }),
    ).not.toThrow();
  });

  it.each([
    [
      'duplicate definition names',
      () => {
        const configuration = validConfiguration();
        return {
          ...configuration,
          canonicalEntities: [
            configuration.canonicalEntities[0]!,
            configuration.canonicalEntities[0]!,
          ],
        };
      },
      /duplicate canonical entity/,
    ],
    [
      'physical table collisions',
      () => {
        const configuration = validConfiguration();
        return {
          ...configuration,
          canonicalEntities: [
            configuration.canonicalEntities[0]!,
            defineCanonicalEntity({
              name: 'OtherEntity',
              tableName: configuration.canonicalEntities[0]!.tableName,
              fields: [],
              relationships: [],
            }),
          ],
        };
      },
      /physical table collision/,
    ],
    [
      'physical column collisions',
      () => {
        const configuration = validConfiguration();
        return {
          ...configuration,
          canonicalEntities: [
            defineCanonicalEntity({
              ...configuration.canonicalEntities[0],
              fields: [
                { name: 'first', type: 'string', persistence: 'transient', columnName: 'shared' },
                { name: 'second', type: 'string', persistence: 'transient', columnName: 'shared' },
              ],
            }),
          ],
        };
      },
      /physical-name collision/,
    ],
    [
      'unknown parent entities',
      () => {
        const configuration = validConfiguration();
        return {
          ...configuration,
          canonicalEntities: [
            defineCanonicalEntity({
              ...configuration.canonicalEntities[0],
              parentEntity: 'MissingParent',
            }),
          ],
        };
      },
      /unknown parent entity/,
    ],
    [
      'unknown canonical relationship targets',
      () => {
        const configuration = validConfiguration();
        return {
          ...configuration,
          canonicalEntities: [
            defineCanonicalEntity({
              ...configuration.canonicalEntities[0],
              relationships: [
                {
                  name: 'owner',
                  targetEntity: 'MissingEntity',
                  cardinality: 'many-to-one',
                },
              ],
            }),
          ],
        };
      },
      /unknown entity/,
    ],
    [
      'cyclic parent entities',
      () => {
        const configuration = validConfiguration();
        const first = defineCanonicalEntity({
          name: 'First',
          parentEntity: 'Second',
          tableName: 'first_entities',
          fields: [],
          relationships: [],
        });
        const second = defineCanonicalEntity({
          name: 'Second',
          parentEntity: 'First',
          tableName: 'second_entities',
          fields: [],
          relationships: [],
        });
        return { ...configuration, canonicalEntities: [first, second] };
      },
      /inheritance cycle/,
    ],
    [
      'physical table names that differ only by case',
      () => {
        const configuration = validConfiguration();
        return {
          ...configuration,
          canonicalEntities: [
            configuration.canonicalEntities[0]!,
            defineCanonicalEntity({
              name: 'OtherEntity',
              tableName: 'ENTITIES',
              fields: [],
              relationships: [],
            }),
          ],
        };
      },
      /physical table collision/,
    ],
    [
      'inherited field redefinitions',
      () => {
        const configuration = validConfiguration();
        const base = configuration.canonicalEntities[0]!;
        const child = defineCanonicalEntity({
          name: 'Child',
          parentEntity: base.name,
          tableName: 'child_entities',
          fields: [
            {
              ...base.fields[0],
              columnName: 'child_identifier',
            },
          ],
          relationships: [],
        });
        return { ...configuration, canonicalEntities: [base, child] };
      },
      /redefines inherited field/,
    ],
    [
      'missing transform declarations',
      () => {
        const configuration = validConfiguration();
        return { ...configuration, transforms: [] };
      },
      /missing transform/,
    ],
    [
      'missing transform targets',
      () => {
        const configuration = validConfiguration();
        return {
          ...configuration,
          transforms: [
            defineMappingTransform({
              ...configuration.transforms[0],
              outputPaths: ['Entity.missing'],
            }),
          ],
        };
      },
      /missing target/,
    ],
    [
      'contract names that collide across entities or versions',
      () => {
        const configuration = validConfiguration();
        return {
          ...configuration,
          contracts: [
            configuration.contracts[0]!,
            defineSystemEntityContract({
              ...configuration.contracts[0],
              version: '2.0.0',
            }),
          ],
        };
      },
      /duplicate contract name/,
    ],
    [
      'same system entity and version registered twice',
      () => {
        const configuration = validConfiguration();
        return {
          ...configuration,
          contracts: [
            configuration.contracts[0]!,
            defineSystemEntityContract({
              ...configuration.contracts[0],
              name: 'other-name',
            }),
          ],
        };
      },
      /contract version/,
    ],
    [
      'impossible mapping direction for a source-only System',
      () => {
        const configuration = validConfiguration();
        return {
          ...configuration,
          systems: [defineSystem({ ...configuration.systems[0], role: 'source' })],
          contracts: [
            defineSystemEntityContract({
              ...configuration.contracts[0],
              fields: [
                {
                  ...configuration.contracts[0]!.fields[0],
                  direction: 'outbound',
                },
              ],
            }),
          ],
        };
      },
      /impossible mapping direction/,
    ],
  ])('rejects %s', (_label, buildConfiguration, expectedError) => {
    expect(() => createContractRegistry(buildConfiguration())).toThrow(expectedError);
  });

  it.each([
    ['unsupported scalar', { type: 'uuid' }],
    ['missing matching normalisation', { type: 'string', matchingRole: 'full' }],
  ])('rejects canonical field configuration with %s', (_label, invalidField) => {
    expect(() =>
      defineCanonicalEntity({
        name: 'Entity',
        tableName: 'entities',
        fields: [{ name: 'value', persistence: 'persistent', ...invalidField }],
        relationships: [],
      }),
    ).toThrow();
  });

  it('rejects non-lossless transforms without declared inverse behavior', () => {
    expect(() =>
      defineMappingTransform({
        name: 'display-name',
        cardinality: 'many-to-one',
        inputPaths: ['Entity.first', 'Entity.last'],
        outputPaths: ['Entity.displayName'],
        lossless: false,
      }),
    ).toThrow(/inverse/i);
  });

  it('rejects transform cardinalities with incompatible field counts', () => {
    expect(() =>
      defineMappingTransform({
        name: 'broken-cardinality',
        cardinality: 'one-to-one',
        inputPaths: ['Entity.first', 'Entity.second'],
        outputPaths: ['Entity.third'],
        lossless: true,
      }),
    ).toThrow(/shape/);
  });

  it('rejects inverse transforms that are not reciprocal', () => {
    const configuration = validConfiguration();
    const forward = defineMappingTransform({
      ...configuration.transforms[0],
      name: 'forward',
      inverseName: 'inverse',
      lossless: false,
    });
    const inverse = defineMappingTransform({
      name: 'inverse',
      cardinality: 'one-to-one',
      inputPaths: ['Entity.value'],
      outputPaths: ['Entity.identifier'],
      lossless: false,
      inverseOf: 'forward',
    });

    expect(() =>
      createContractRegistry({
        ...configuration,
        transforms: [forward, inverse],
      }),
    ).toThrow(/reciprocal inverse/);
  });
});

function validConfiguration(): RegistryConfiguration {
  const entity = defineCanonicalEntity({
    name: 'Entity',
    tableName: 'entities',
    fields: [
      {
        name: 'identifier',
        type: 'string',
        persistence: 'persistent',
        matchingRole: 'full',
        normalisation: 'trim-lowercase',
        authoritativeSystems: ['hr'],
      },
      { name: 'value', type: 'integer', persistence: 'transient' },
    ],
    relationships: [],
  });
  const system = defineSystem({ name: 'hr', label: 'HR', role: 'source' });
  const transform = defineMappingTransform({
    name: 'identity-transform',
    cardinality: 'one-to-one',
    inputPaths: ['Entity.identifier'],
    outputPaths: ['Entity.identifier'],
    lossless: true,
  });
  const contract = defineSystemEntityContract({
    name: 'hr-entity',
    version: '1.0.0',
    system: 'hr',
    entity: 'Entity',
    physicalName: 'hr_entities',
    fields: [
      {
        name: 'identifier',
        localPath: 'records.identifier',
        canonicalPath: 'Entity.identifier',
        direction: 'inbound',
        correspondence: 'transform',
        transform: 'identity-transform',
        required: true,
      },
    ],
    relationships: [],
  });

  return {
    canonicalEntities: [entity],
    systems: [system],
    contracts: [contract],
    transforms: [transform],
  };
}
