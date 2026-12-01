// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { MockAppClient } from '../../../../packages/engine/src/webhooks/app-client.js';
import {
  HrEmployeeUpdatedToLearningAdapter,
  hrEmployeeUpdatedToLearningProcess,
} from './hr-employee-updated.js';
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
    event: 'employee-updated',
    payload: {
      specversion: '1.0',
      data: {
        id: 42,
        employeeId: 'EMP-42',
        firstName: 'Avery',
        email: 'avery.stone@example.test',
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
    event: 'employee-updated',
    actionIndex: 0,
    targetSystem: 'learning',
    appClient,
  };
}

describe('HrEmployeeUpdatedToLearningAdapter', () => {
  it('is registered for production HR employee-updated events', () => {
    const registry = new ProcessReactionRegistry();
    registerProcessReactionContributions(
      registry,
      [hrEmployeeUpdatedToLearningProcess],
    );

    expect(
      registry.find({
        sourceSystem: 'hr',
        event: 'employee-updated',
      }).map(({ reaction }) => reaction.name),
    ).toEqual(['hr-employee-updated-to-learning']);
  });

  it('resolves identities and transforms an update without a mapping intent', async () => {
    const appClient = new MockAppClient([
      {
        entity_id: 'entity-employee',
        internal_id: 'canonical-employee-42',
        target_system: 'hr',
        external_id: '42',
      },
      {
        entity_id: 'entity-employee',
        internal_id: 'canonical-employee-42',
        target_system: 'learning',
        external_id: 'learning-employee-42',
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
    const adapter = new HrEmployeeUpdatedToLearningAdapter();
    const source = trigger();
    const adapterContext = context(appClient);

    const prepared = await adapter.prepare(source, adapterContext);
    const operation = adapter.transform(source, prepared, adapterContext);

    expect(operation).toEqual({
      operation: 'learning.updateEmployee',
      targetId: 'learning-employee-42',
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
        email: 'avery.stone@example.test',
        managerId: 'learning-manager-9',
      },
    });
  });

  it('fails preparation when the employee mapping is missing', async () => {
    const adapter = new HrEmployeeUpdatedToLearningAdapter();
    const source = trigger();
    const adapterContext = context(new MockAppClient());

    await expect(adapter.prepare(source, adapterContext)).rejects.toMatchObject({
      name: 'AppClientError',
      operation: 'resolveMapping',
      reason: 'MAPPING_NOT_FOUND',
    });
  });

  it('fails preparation when a referenced manager mapping is missing', async () => {
    const appClient = new MockAppClient([{
      entity_id: 'entity-employee',
      internal_id: 'canonical-employee-42',
      target_system: 'hr',
      external_id: '42',
    }, {
      entity_id: 'entity-employee',
      internal_id: 'canonical-employee-42',
      target_system: 'learning',
      external_id: 'learning-employee-42',
    }]);
    const adapter = new HrEmployeeUpdatedToLearningAdapter();

    await expect(adapter.prepare(
      trigger(),
      context(appClient),
    )).rejects.toMatchObject({
      name: 'AppClientError',
      operation: 'resolveMapping',
      reason: 'MAPPING_NOT_FOUND',
    });
  });

  it('rejects an update payload without changed fields', async () => {
    const adapter = new HrEmployeeUpdatedToLearningAdapter();
    const source = {
      ...trigger(),
      payload: {
        data: {
          id: 42,
          version: 2,
        },
      },
    };

    await expect(adapter.prepare(
      source,
      context(new MockAppClient()),
    )).rejects.toMatchObject({
      name: 'ZodError',
    });
  });

  it('maps a combined name update through canonical employee identity', async () => {
    const appClient = new MockAppClient([
      {
        entity_id: 'entity-employee',
        internal_id: 'canonical-employee-42',
        target_system: 'hr',
        external_id: '42',
      },
      {
        entity_id: 'entity-employee',
        internal_id: 'canonical-employee-42',
        target_system: 'learning',
        external_id: 'learning-employee-42',
      },
    ]);
    const adapter = new HrEmployeeUpdatedToLearningAdapter();
    const source = trigger({
      firstName: undefined,
      email: undefined,
      managerId: undefined,
      displayName: 'Avery Stone',
    });
    const adapterContext = context(appClient);

    const prepared = await adapter.prepare(source, adapterContext);

    expect(adapter.transform(source, prepared, adapterContext)).toEqual({
      operation: 'learning.updateEmployee',
      targetId: 'learning-employee-42',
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
      },
    });
  });
});
