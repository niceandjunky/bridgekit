// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  ActionOperationRegistry,
  ActionOperationContractError,
} from './action-operation.js';

describe('ActionOperationRegistry', () => {
  it('rejects host operations without a namespace', () => {
    const registry = new ActionOperationRegistry();

    expect(() => registry.register({
      operation: 'provisionMember',
      processOutputSchema: z.toJSONSchema(z.object({})),
      driverInputSchema: z.toJSONSchema(z.object({})),
    })).toThrowError(
      'INVALID_OPERATION: provisionMember must be namespaced',
    );
  });

  it('validates a registered namespaced operation at Process and Driver seams', () => {
    const registry = new ActionOperationRegistry().register({
      operation: 'host.provisionMember',
      processOutputSchema: z.toJSONSchema(z.object({
        operation: z.literal('host.provisionMember'),
        payload: z.object({ memberId: z.string().min(1) }),
      })),
      driverInputSchema: z.toJSONSchema(z.object({
        targetSystem: z.string().min(1),
        operation: z.literal('host.provisionMember'),
        payload: z.object({ memberId: z.string().min(1) }),
        idempotencyKey: z.string().min(1),
      })),
    });

    expect(() => registry.validateProcessOutput({
      operation: 'host.provisionMember',
      payload: { memberId: 'member-42' },
    })).not.toThrow();
    expect(() => registry.validateDriverInput({
      targetSystem: 'destination',
      operation: 'host.provisionMember',
      payload: { memberId: 'member-42' },
      idempotencyKey: 'transaction-1#0',
    })).not.toThrow();
    expect(() => registry.validateProcessOutput({
      operation: 'host.provisionMember',
      payload: {},
    })).toThrowError(ActionOperationContractError);
    expect(() => registry.validateDriverInput({
      targetSystem: 'destination',
      operation: 'host.provisionMember',
      payload: { memberId: 42 },
      idempotencyKey: 'transaction-1#0',
    })).toThrowError(ActionOperationContractError);
    expect(() => registry.validateDriverInput({
      targetSystem: 'destination',
      operation: 'host.unknown',
      payload: {},
      idempotencyKey: 'transaction-1#0',
    })).toThrowError('UNREGISTERED_OPERATION: host.unknown');
  });

  it('round-trips contracts for isolated worker use', () => {
    const registry = new ActionOperationRegistry().register({
      operation: 'host.provisionMember',
      processOutputSchema: z.toJSONSchema(z.object({
        operation: z.literal('host.provisionMember'),
        payload: z.object({ memberId: z.string().min(1) }),
      })),
      driverInputSchema: z.toJSONSchema(z.object({
        targetSystem: z.string().min(1),
        operation: z.literal('host.provisionMember'),
        payload: z.object({ memberId: z.string().min(1) }),
        idempotencyKey: z.string().min(1),
      })),
    });

    const restored = ActionOperationRegistry.deserialize(registry.serialize());

    expect(() => restored.validateDriverInput({
      targetSystem: 'destination',
      operation: 'host.provisionMember',
      payload: { memberId: 42 },
      idempotencyKey: 'transaction-1#0',
    })).toThrowError(ActionOperationContractError);
  });
});
