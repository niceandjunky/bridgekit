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
        operation: 'host.provisionRecord',
        payload: prepared,
      };
    },
  };
}

describe('ProcessReactionRegistry', () => {
  it('selects every applicable reaction in deterministic order', () => {
    const registry = new ProcessReactionRegistry();
    const event = {
      sourceSystem: 'source',
      event: 'record-created',
    } as const;

    registry
      .register(event, reaction('send-to-reporting', 'reporting'))
      .register(event, reaction('send-to-destination', 'destination'))
      .register(event, reaction('send-to-archive', 'archive'));

    expect(
      registry.find(event).map(({ reaction: selected, actionIndex }) => ({
        name: selected.name,
        targetSystem: selected.targetSystem,
        actionIndex,
      })),
    ).toEqual([
      {
        name: 'send-to-archive',
        targetSystem: 'archive',
        actionIndex: 0,
      },
      {
        name: 'send-to-destination',
        targetSystem: 'destination',
        actionIndex: 1,
      },
      {
        name: 'send-to-reporting',
        targetSystem: 'reporting',
        actionIndex: 2,
      },
    ]);
  });

  it('breaks same-target ordering ties by reaction name', () => {
    const registry = new ProcessReactionRegistry();
    const event = {
      sourceSystem: 'source',
      event: 'record-created',
    } as const;

    registry
      .register(event, reaction('update-reporting', 'reporting'))
      .register(event, reaction('create-reporting', 'reporting'));

    expect(
      registry.find(event).map(({ reaction: selected, actionIndex }) => [
        selected.name,
        actionIndex,
      ]),
    ).toEqual([
      ['create-reporting', 0],
      ['update-reporting', 1],
    ]);
  });

  it('returns no reactions for an unregistered Business Event', () => {
    const registry = new ProcessReactionRegistry();

    expect(registry.find({
      sourceSystem: 'source',
      event: 'record-created',
    })).toEqual([]);
  });

  it('rejects duplicate reaction contributions for one Business Event', () => {
    const registry = new ProcessReactionRegistry();
    const event = {
      sourceSystem: 'source',
      event: 'record-created',
    } as const;

    registry.register(event, reaction('provision-record', 'destination'));

    expect(() => {
      registry.register(event, reaction('provision-record', 'destination'));
    }).toThrow(
      'Duplicate Process Reaction provision-record for source/record-created',
    );
  });
});
