// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import {
  ProcessReactionRegistry,
  type ProcessReaction,
} from './process-reaction.js';

function reaction(
  name: string,
  targetSystem: string,
): ProcessReaction {
  return {
    name,
    targetSystem,
    async prepare(trigger) {
      return trigger.payload;
    },
    transform(_trigger, prepared) {
      return {
        operation: 'host.provisionMember',
        payload: prepared,
      };
    },
  };
}

describe('ProcessReactionRegistry', () => {
  it('selects every applicable reaction in deterministic order', () => {
    const registry = new ProcessReactionRegistry();
    const event = {
      sourceSystem: 'recruitment',
      event: 'candidate-created',
    } as const;

    registry
      .register(event, reaction('send-to-payroll', 'payroll'))
      .register(event, reaction('send-to-learning', 'learning'))
      .register(event, reaction('send-to-app', 'app'));

    expect(
      registry.find(event).map(({ reaction: selected, actionIndex }) => ({
        name: selected.name,
        targetSystem: selected.targetSystem,
        actionIndex,
      })),
    ).toEqual([
      {
        name: 'send-to-app',
        targetSystem: 'app',
        actionIndex: 0,
      },
      {
        name: 'send-to-learning',
        targetSystem: 'learning',
        actionIndex: 1,
      },
      {
        name: 'send-to-payroll',
        targetSystem: 'payroll',
        actionIndex: 2,
      },
    ]);
  });

  it('returns no reactions for an unregistered Business Event', () => {
    const registry = new ProcessReactionRegistry();

    expect(registry.find({
      sourceSystem: 'recruitment',
      event: 'candidate-created',
    })).toEqual([]);
  });

  it('rejects duplicate reaction contributions for one Business Event', () => {
    const registry = new ProcessReactionRegistry();
    const event = {
      sourceSystem: 'recruitment',
      event: 'candidate-created',
    } as const;

    registry.register(event, reaction('provision-member', 'learning'));

    expect(() => {
      registry.register(event, reaction('provision-member', 'learning'));
    }).toThrow(
      'Duplicate Process Reaction provision-member for recruitment/candidate-created',
    );
  });
});
