// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import {
  createPersonEmployeeActionOperationRegistry,
} from './learning/entities/employee.js';
import { ActionOperationRegistry } from '@niceandjunky/bridgekit-engine';
import { bridgekitSystemContribution } from './contribution.js';
import {
  createContractRegistry,
} from '@niceandjunky/bridgekit-engine';
import {
  defineCanonicalEntity,
  defineSystemEntityContract,
} from '@niceandjunky/bridgekit-engine';

const personEmployeeRegistry = createContractRegistry(
  bridgekitSystemContribution,
);

describe('System contribution registry', () => {
  it('declares all domain Sync persistence contributions once', () => {
    const sync = {};
    const entities = {
      getRepository: () => ({}),
    };
    const context = { sync, entities } as never;
    const composition =
      bridgekitSystemContribution.syncPersistenceContributions!(
        context,
      );

    expect(Object.keys(context)).toEqual(['sync', 'entities']);
    expect(context).not.toHaveProperty('prepare');
    expect(context).not.toHaveProperty('exec');
    expect(context).not.toHaveProperty('transaction');
    expect(composition.contributions?.map(({ kind, name }) => ({
      kind,
      name,
    }))).toEqual([
      {
        kind: 'APPLY_SYNC_RECONCILIATION_CONTRIBUTION',
        name: 'employee-reconciliation',
      },
      {
        kind: 'APPLY_SYNC_PROCESS_CONTRIBUTION',
        name: 'hr-employees-learning-process',
      },
      {
        kind: 'APPLY_SYNC_FINALIZATION_CONTRIBUTION',
        name: 'employee-absence-finalization',
      },
    ]);
  });

  it('requires update payloads after worker contract serialization', () => {
    const operationRegistry = createPersonEmployeeActionOperationRegistry();
    const registries = [
      operationRegistry,
      ActionOperationRegistry.deserialize(operationRegistry.serialize()),
    ];
    const processOutput = {
      operation: 'learning.updateEmployee',
      targetId: 'employee-1',
      payload: {},
    };
    const driverInput = {
      targetSystem: 'learning',
      operation: 'learning.updateEmployee',
      targetId: 'employee-1',
      payload: {},
      idempotencyKey: 'transaction-1#0',
    };

    for (const registry of registries) {
      expect(() => registry.validateProcessOutput(processOutput))
        .toThrowError(/INVALID_PROCESS_OUTPUT/);
      expect(() => registry.validateDriverInput(driverInput))
        .toThrowError(/INVALID_DRIVER_INPUT/);
    }
  });

  it('resolves versioned canonical entities, Systems, and inherited members', () => {
    const person = personEmployeeRegistry.getCanonicalEntity('Person');
    const employee = personEmployeeRegistry.getCanonicalEntity('Employee');

    expect(person).toMatchObject({
      version: '0.1.0',
      label: 'Person',
      labelPlural: 'People',
      identityStrategy: 'app-uuid',
      tableName: 'people',
    });
    expect(employee).toMatchObject({
      version: '0.1.0',
      parentEntity: 'Person',
      label: 'Employee',
      labelPlural: 'Employees',
      identityStrategy: 'app-uuid',
      tableName: 'employees',
    });
    expect(employee.fields).not.toContainEqual(expect.objectContaining({ name: 'email' }));
    expect(personEmployeeRegistry.getField('Employee', 'email')).toBe(
      person.fields.find((field) => field.name === 'email'),
    );
    expect(personEmployeeRegistry.getSystem('hr').label).toBe('Human Resources');
    expect(personEmployeeRegistry.getSystem('learning').role).toBe('destination');
  });

  it('exposes HR and Learning contracts with independent requiredness', () => {
    const hr = personEmployeeRegistry.getContract('hr', 'Employee', '0.1.0');
    const learning = personEmployeeRegistry.getContract('learning', 'Employee', '0.1.0');

    expect(hr.fields.find((field) => field.name === 'systemRecordId')?.required).toBe(true);
    expect(hr.fields.find((field) => field.name === 'employeeId')?.required).toBe(false);
    expect(hr.fields.find((field) => field.name === 'email')?.required).toBe(false);
    expect(learning.fields.find((field) => field.name === 'email')?.required).toBe(true);
    expect(hr.relationships).toContainEqual(
      expect.objectContaining({
        name: 'manager',
        canonicalRelationship: 'Employee.manager',
      }),
    );
    expect(personEmployeeRegistry.getRelationship('Employee', 'manager')).toMatchObject({
      targetEntity: 'Employee',
      cardinality: 'many-to-one',
      resolution: 'identity',
    });
    expect(personEmployeeRegistry.getRelationship('Employee', 'person')).toMatchObject({
      targetEntity: 'Person',
      cardinality: 'many-to-one',
      resolution: 'identity',
    });
  });

  it('applies direct, transformed, and ignored contract outcomes', () => {
    const hr = personEmployeeRegistry.getContract('hr', 'Employee', '0.1.0');
    const learning = personEmployeeRegistry.getContract(
      'learning',
      'Employee',
      '0.1.0',
    );
    const displayName = hr.fields.find((field) => field.name === 'displayName');
    const systemRecordId = hr.fields.find(
      (field) => field.name === 'systemRecordId',
    );
    const transform = personEmployeeRegistry.getTransform('person-names-to-display-name');
    const inverse = personEmployeeRegistry.getTransform('person-display-name-to-names');

    expect(hr.fields.find((field) => field.name === 'email')?.correspondence).toBe('direct');
    expect(systemRecordId?.correspondence).toBe('ignored');
    expect(hr.fields.find((field) => field.name === 'employeeId'))
      .toMatchObject({
        canonicalPath: 'Employee.employeeId',
        correspondence: 'direct',
      });
    expect(learning.fields.map((field) => field.name)).not.toContain('displayName');
    expect(displayName?.correspondence).toBe('transform');
    expect(displayName).toMatchObject({
      transform: 'person-display-name-to-names',
      canonicalPaths: ['Person.firstName', 'Person.lastName'],
    });
    if (transform.cardinality !== 'many-to-one') {
      throw new Error('Expected a many-to-one name transform');
    }
    if (inverse.cardinality !== 'one-to-many') {
      throw new Error('Expected a one-to-many inverse name transform');
    }
    expect(transform.apply(['Ada', 'Lovelace'])).toBe('Ada Lovelace');
    expect(inverse.apply('Ada Lovelace')).toEqual(['Ada', 'Lovelace']);
  });

  it('rejects inherited field redefinitions on Employee', () => {
    const person = bridgekitSystemContribution.canonicalEntities.find(
      (entity) => entity.name === 'Person',
    )!;
    const employee = bridgekitSystemContribution.canonicalEntities.find(
      (entity) => entity.name === 'Employee',
    )!;
    const invalidEmployee = defineCanonicalEntity({
      ...employee,
      fields: [
        ...employee.fields,
        { ...person.fields[0]! },
      ],
    });

    expect(() =>
      createContractRegistry({
        ...bridgekitSystemContribution,
        canonicalEntities: [person, invalidEmployee],
      }),
    ).toThrow(/redefines inherited field Employee\./);
  });

  it('requires specialisations to declare their parent identity relationship', () => {
    const person = bridgekitSystemContribution.canonicalEntities.find(
      (entity) => entity.name === 'Person',
    )!;
    const employee = bridgekitSystemContribution.canonicalEntities.find(
      (entity) => entity.name === 'Employee',
    )!;
    const invalidEmployee = defineCanonicalEntity({
      ...employee,
      relationships: employee.relationships.filter(
        (relationship) => relationship.targetEntity !== 'Person',
      ),
    });

    expect(() =>
      createContractRegistry({
        ...bridgekitSystemContribution,
        canonicalEntities: [person, invalidEmployee],
      }),
    ).toThrow(/Employee must declare a relationship to parent entity Person/);
  });

  it('rejects transformed fields that omit part of the transform result', () => {
    const hr = bridgekitSystemContribution.contracts.find(
      (contract) => contract.system === 'hr',
    )!;
    const invalidContract = defineSystemEntityContract({
      ...hr,
      fields: hr.fields.map((field) =>
        field.name === 'displayName' && field.correspondence === 'transform'
          ? { ...field, canonicalPaths: ['Person.firstName'] }
          : field,
      ),
    });

    expect(() =>
      createContractRegistry({
        ...bridgekitSystemContribution,
        contracts: [invalidContract],
      }),
    ).toThrow(/complete canonical path set/);
  });

  it('rejects contract paths owned by neither the entity nor its parents', () => {
    const hr = bridgekitSystemContribution.contracts.find(
      (contract) => contract.system === 'hr',
    )!;
    const invalidContract = defineSystemEntityContract({
      ...hr,
      entity: 'Person',
      fields: [
        {
          name: 'department',
          localPath: 'data.department',
          canonicalPath: 'Employee.department',
          direction: 'inbound',
          correspondence: 'direct',
          required: false,
        },
      ],
      relationships: [],
    });

    expect(() =>
      createContractRegistry({
        ...bridgekitSystemContribution,
        contracts: [invalidContract],
      }),
    ).toThrow(/invalid canonical field path Employee\.department/);
  });
});
