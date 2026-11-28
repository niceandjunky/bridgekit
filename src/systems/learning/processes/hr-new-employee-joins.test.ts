// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { MockAppClient } from '../../../engine/webhooks/app-client.js';
import {
  HrNewEmployeeJoinsToLearningAdapter,
  hrNewEmployeeJoinsToLearningProcess,
} from './hr-new-employee-joins.js';
import type {
  WebhookAdapterContext,
  WebhookTrigger,
} from '../../../adapters/registry.js';
import {
  createProcessReactionRegistry,
  registerProcessReactionContributions,
} from '../../../adapters/registry.js';

function trigger(overrides: Record<string, unknown> = {}): WebhookTrigger {
  return {
    transactionId: 'transaction-1',
    system: 'hr',
    event: 'new-employee-joins',
    payload: {
      specversion: '1.0',
      data: {
        employeeId: 'employee-42',
        firstName: 'Avery',
        lastName: 'Stone',
        email: 'avery@example.test',
        department: 'Engineering',
        startDate: '2026-11-24',
        managerId: 'manager-7',
        ...overrides,
      },
    },
  };
}

function context(appClient: MockAppClient): WebhookAdapterContext {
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
  it('is registered for production HR new-employee-joins events', () => {
    const registry = createProcessReactionRegistry();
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
      external_id: 'employee-42',
    }, {
      entity_id: 'entity-employee',
      internal_id: 'canonical-manager-7',
      target_system: 'hr',
      external_id: 'manager-7',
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
      operation: 'createEmployee',
      payload: {
        employeeId: 'employee-42',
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
        sourceExternalId: 'employee-42',
      },
    });
  });

  it('maps a split name through canonical identity for Learning', async () => {
    const appClient = new MockAppClient([
      {
        entity_id: 'entity-employee',
        internal_id: 'canonical-employee-42',
        target_system: 'hr',
        external_id: 'employee-42',
      },
      {
        entity_id: 'entity-employee',
        internal_id: 'canonical-manager-7',
        target_system: 'hr',
        external_id: 'manager-7',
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
      operation: 'createEmployee',
      payload: {
        employeeId: 'employee-42',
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
        sourceExternalId: 'employee-42',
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
      operation: 'createEmployee',
      payload: {
        employeeId: 'employee-42',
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
        sourceExternalId: 'employee-42',
      },
      materializationIntent: {
        entityId: 'entity-employee',
        sourceSystem: 'hr',
        sourceExternalId: 'employee-42',
        person: {
          firstName: 'Avery',
          lastName: 'Stone',
          email: 'avery@example.test',
        },
      },
    });
  });
});
