// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { MockAppClient } from '../../../../packages/engine/src/webhooks/app-client.js';
import {
  HrNewEmployeeJoinsToLearningAdapter,
  hrNewEmployeeJoinsToLearningProcess,
} from './hr-new-employee-joins.js';
import {
  ProcessReactionRegistry,
  registerProcessReactionContributions,
  type ProcessReactionContext,
  type ProcessReactionTrigger,
} from '../../../engine/contracts/process-reaction.js';

function trigger(overrides: Record<string, unknown> = {}): ProcessReactionTrigger {
  return {
    transactionId: 'transaction-1',
    system: 'hr',
    event: 'new-employee-joins',
    payload: {
      specversion: '1.0',
      data: {
        id: 42,
        employeeId: 'EMP-42',
        firstName: 'Avery',
        lastName: 'Stone',
        email: 'avery@example.test',
        department: 'Engineering',
        startDate: '2026-11-24',
        managerId: 7,
        ...overrides,
      },
    },
  };
}

function context(appClient: MockAppClient): ProcessReactionContext {
  return {
    transactionId: 'transaction-1',
    system: 'hr',
    event: 'new-employee-joins',
    actionIndex: 0,
    targetSystem: 'learning',
    appClient,
  };
}

describe('HrNewEmployeeJoinsToLearningAdapter', () => {
  it('rekeys a legacy HR business-ID mapping to the generated record ID', async () => {
    const appClient = new MockAppClient([
      {
        entity_id: 'entity-employee',
        internal_id: 'canonical-employee-42',
        target_system: 'hr',
        external_id: 'emp-42',
      },
      {
        entity_id: 'entity-employee',
        internal_id: 'canonical-manager-7',
        target_system: 'hr',
        external_id: 'manager-emp-7',
      },
      {
        entity_id: 'entity-employee',
        internal_id: 'canonical-manager-7',
        target_system: 'learning',
        external_id: 'learning-manager-9',
      },
    ]);
    const adapter = new HrNewEmployeeJoinsToLearningAdapter();
    const source = trigger({ managerEmployeeId: 'manager-emp-7' });
    const adapterContext = context(appClient);

    const prepared = await adapter.prepare(source, adapterContext);

    expect(adapter.transform(source, prepared, adapterContext)).toMatchObject({
      mappingRekeyIntents: [
        {
          entityId: 'entity-employee',
          internalId: 'canonical-employee-42',
          system: 'hr',
          externalId: '42',
        },
        {
          entityId: 'entity-employee',
          internalId: 'canonical-manager-7',
          system: 'hr',
          externalId: '7',
        },
      ],
    });
  });

  it('keeps the HR system record ID separate from the business employeeId', async () => {
    const appClient = new MockAppClient();
    const adapter = new HrNewEmployeeJoinsToLearningAdapter();
    const source = trigger({
      id: 42,
      employeeId: 1234,
      managerId: undefined,
    });
    const adapterContext = context(appClient);

    const prepared = await adapter.prepare(source, adapterContext);

    expect(adapter.transform(source, prepared, adapterContext)).toMatchObject({
      payload: {
        employeeId: '1234',
      },
      mappingIntent: {
        sourceExternalId: '42',
      },
      materializationIntent: {
        employeeId: '1234',
        sourceExternalId: '42',
      },
    });
  });

  it('is registered for production HR new-employee-joins events', () => {
    const registry = new ProcessReactionRegistry();
    registerProcessReactionContributions(
      registry,
      [hrNewEmployeeJoinsToLearningProcess],
    );

    expect(
      registry.find({
        sourceSystem: 'hr',
        event: 'new-employee-joins',
      }).map(({ reaction }) => reaction.name),
    ).toEqual(['hr-new-employee-joins-to-learning']);
  });

  it('resolves the manager mapping and transforms deterministically', async () => {
    const appClient = new MockAppClient([{
      entity_id: 'entity-employee',
      internal_id: 'canonical-employee-42',
      target_system: 'hr',
      external_id: '42',
    }, {
      entity_id: 'entity-employee',
      internal_id: 'canonical-manager-7',
      target_system: 'hr',
      external_id: '7',
    }, {
      entity_id: 'entity-employee',
      internal_id: 'canonical-manager-7',
      target_system: 'learning',
      external_id: 'learning-manager-9',
    }]);
    const adapter = new HrNewEmployeeJoinsToLearningAdapter();
    const source = trigger();
    const adapterContext = context(appClient);

    const prepared = await adapter.prepare(source, adapterContext);
    const operation = adapter.transform(source, prepared, adapterContext);

    expect(operation).toEqual({
      operation: 'learning.createEmployee',
      desireIntent: {
        entityId: 'entity-employee',
        internalId: 'canonical-employee-42',
        sourceSystem: 'hr',
        sourceExternalId: '42',
      },
      projectionIntent: {
        entity: 'Employee',
        internalId: 'canonical-employee-42',
        projection: { employeeId: 'emp-42' },
      },
      payload: {
        employeeId: 'emp-42',
        firstName: 'Avery',
        lastName: 'Stone',
        email: 'avery@example.test',
        department: 'Engineering',
        startDate: '2026-11-24',
        managerId: 'learning-manager-9',
      },
      mappingIntent: {
        entityId: 'entity-employee',
        internalId: 'canonical-employee-42',
        targetSystem: 'learning',
        sourceSystem: 'hr',
        sourceExternalId: '42',
      },
    });
  });

  it('maps a split name through canonical identity for Learning', async () => {
    const appClient = new MockAppClient([
      {
        entity_id: 'entity-employee',
        internal_id: 'canonical-employee-42',
        target_system: 'hr',
        external_id: '42',
      },
      {
        entity_id: 'entity-employee',
        internal_id: 'canonical-manager-7',
        target_system: 'hr',
        external_id: '7',
      },
      {
        entity_id: 'entity-employee',
        internal_id: 'canonical-manager-7',
        target_system: 'learning',
        external_id: 'learning-manager-9',
      },
    ]);
    const adapter = new HrNewEmployeeJoinsToLearningAdapter();
    const source = trigger({
      firstName: undefined,
      lastName: undefined,
      displayName: 'Avery Stone',
    });
    const adapterContext = context(appClient);

    const prepared = await adapter.prepare(source, adapterContext);

    expect(adapter.transform(source, prepared, adapterContext)).toEqual({
      operation: 'learning.createEmployee',
      desireIntent: {
        entityId: 'entity-employee',
        internalId: 'canonical-employee-42',
        sourceSystem: 'hr',
        sourceExternalId: '42',
      },
      projectionIntent: {
        entity: 'Employee',
        internalId: 'canonical-employee-42',
        projection: { employeeId: 'emp-42' },
      },
      payload: {
        employeeId: 'emp-42',
        firstName: 'Avery',
        lastName: 'Stone',
        email: 'avery@example.test',
        department: 'Engineering',
        startDate: '2026-11-24',
        managerId: 'learning-manager-9',
      },
      mappingIntent: {
        entityId: 'entity-employee',
        internalId: 'canonical-employee-42',
        targetSystem: 'learning',
        sourceSystem: 'hr',
        sourceExternalId: '42',
      },
    });
  });

  it('defers canonical employee materialization for unmapped HR identities', async () => {
    const appClient = new MockAppClient();
    const adapter = new HrNewEmployeeJoinsToLearningAdapter();
    const source = trigger({ managerId: undefined });
    const adapterContext = context(appClient);

    const prepared = await adapter.prepare(source, adapterContext);

    expect(adapter.transform(source, prepared, adapterContext)).toEqual({
      operation: 'learning.createEmployee',
      desireIntent: {
        entityId: 'entity-employee',
        sourceSystem: 'hr',
        sourceExternalId: '42',
      },
      payload: {
        employeeId: 'emp-42',
        firstName: 'Avery',
        lastName: 'Stone',
        email: 'avery@example.test',
        department: 'Engineering',
        startDate: '2026-11-24',
      },
      mappingIntent: {
        entityId: 'entity-employee',
        targetSystem: 'learning',
        sourceSystem: 'hr',
        sourceExternalId: '42',
      },
      materializationIntent: {
        entityId: 'entity-employee',
        sourceSystem: 'hr',
        sourceExternalId: '42',
        employeeId: 'emp-42',
        person: {
          firstName: 'Avery',
          lastName: 'Stone',
          email: 'avery@example.test',
        },
      },
    });
  });
});
