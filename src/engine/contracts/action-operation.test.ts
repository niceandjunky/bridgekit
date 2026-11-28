// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  ActionOperationRegistry,
  ActionOperationContractError,
} from './action-operation.js';

describe('ActionOperationRegistry', () => {
  it('validates a registered namespaced operation at Process and Driver seams', () => {
    const registry = new ActionOperationRegistry().register({
      operation: 'host.provisionMember',
      processOutputSchema: z.object({
        operation: z.literal('host.provisionMember'),
        payload: z.object({ memberId: z.string().min(1) }),
      }),
      driverInputSchema: z.object({
        targetSystem: z.string().min(1),
        operation: z.literal('host.provisionMember'),
        payload: z.object({ memberId: z.string().min(1) }),
        idempotencyKey: z.string().min(1),
      }),
    });

    expect(() => registry.validateProcessOutput({
      operation: 'host.provisionMember',
      payload: { memberId: 'member-42' },
    })).not.toThrow();
    expect(() => registry.validateDriverInput({
      targetSystem: 'learning',
      operation: 'host.provisionMember',
      payload: { memberId: 'member-42' },
      idempotencyKey: 'transaction-1#0',
    })).not.toThrow();
    expect(() => registry.validateProcessOutput({
      operation: 'host.provisionMember',
      payload: {},
    })).toThrowError(ActionOperationContractError);
    expect(() => registry.validateDriverInput({
      targetSystem: 'learning',
      operation: 'host.provisionMember',
      payload: { memberId: 42 },
      idempotencyKey: 'transaction-1#0',
    })).toThrowError(ActionOperationContractError);
    expect(() => registry.validateDriverInput({
      targetSystem: 'learning',
      operation: 'host.unknown',
      payload: {},
      idempotencyKey: 'transaction-1#0',
    })).toThrowError('UNREGISTERED_OPERATION: host.unknown');
  });
});
