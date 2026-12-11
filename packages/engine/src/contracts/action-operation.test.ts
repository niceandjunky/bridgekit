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
      operation: 'provisionRecord',
      processOutputSchema: z.toJSONSchema(z.object({})),
      driverInputSchema: z.toJSONSchema(z.object({})),
    })).toThrowError(
      'INVALID_OPERATION: provisionRecord must be namespaced',
    );
  });

  it('rejects malformed registration with the public contract error', () => {
    const registry = new ActionOperationRegistry();

    expect(() => registry.register({
      operation: 'host.provisionRecord',
      processOutputSchema: { type: 'not-a-json-schema-type' },
      driverInputSchema: z.toJSONSchema(z.object({})),
    })).toThrowError(ActionOperationContractError);
  });

  it('rejects a null registration with the public contract error', () => {
    const registry = new ActionOperationRegistry();

    expect(() => Reflect.apply(registry.register, registry, [null]))
      .toThrowError(ActionOperationContractError);
  });

  it('rejects duplicate registration with the public contract error', () => {
    const contract = {
      operation: 'host.provisionRecord',
      processOutputSchema: z.toJSONSchema(z.object({})),
      driverInputSchema: z.toJSONSchema(z.object({})),
    };
    const registry = new ActionOperationRegistry().register(contract);

    expect(() => registry.register(contract)).toThrowError(
      ActionOperationContractError,
    );
  });

  it('validates a registered namespaced operation at Process and Driver seams', () => {
    const registry = new ActionOperationRegistry().register({
      operation: 'host.provisionRecord',
      processOutputSchema: z.toJSONSchema(z.object({
        operation: z.literal('host.provisionRecord'),
        payload: z.object({ recordId: z.string().min(1) }),
      })),
      driverInputSchema: z.toJSONSchema(z.object({
        targetSystem: z.string().min(1),
        operation: z.literal('host.provisionRecord'),
        payload: z.object({ recordId: z.string().min(1) }),
        idempotencyKey: z.string().min(1),
      })),
    });

    expect(() => registry.validateProcessOutput({
      operation: 'host.provisionRecord',
      payload: { recordId: 'record-42' },
    })).not.toThrow();
    expect(() => registry.validateDriverInput({
      targetSystem: 'destination',
      operation: 'host.provisionRecord',
      payload: { recordId: 'record-42' },
      idempotencyKey: 'transaction-1#0',
    })).not.toThrow();
    expect(() => registry.validateProcessOutput({
      operation: 'host.provisionRecord',
      payload: {},
    })).toThrowError(ActionOperationContractError);
    expect(() => registry.validateDriverInput({
      targetSystem: 'destination',
      operation: 'host.provisionRecord',
      payload: { recordId: 42 },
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
      operation: 'host.provisionRecord',
      processOutputSchema: z.toJSONSchema(z.object({
        operation: z.literal('host.provisionRecord'),
        payload: z.object({ recordId: z.string().min(1) }),
      })),
      driverInputSchema: z.toJSONSchema(z.object({
        targetSystem: z.string().min(1),
        operation: z.literal('host.provisionRecord'),
        payload: z.object({ recordId: z.string().min(1) }),
        idempotencyKey: z.string().min(1),
      })),
    });

    const restored = ActionOperationRegistry.deserialize(registry.serialize());

    expect(() => restored.validateDriverInput({
      targetSystem: 'destination',
      operation: 'host.provisionRecord',
      payload: { recordId: 42 },
      idempotencyKey: 'transaction-1#0',
    })).toThrowError(ActionOperationContractError);
  });
});
