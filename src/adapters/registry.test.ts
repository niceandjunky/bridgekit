// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import {
  createProcessReactionRegistry,
} from './registry.js';

describe('adapter registry', () => {
  it('does not register concrete Process Reactions without a contribution', () => {
    const registry = createProcessReactionRegistry();

    expect(registry.find({
      sourceSystem: 'hr',
      event: 'new-employee-joins',
    })).toEqual([]);
    expect(registry.find({
      sourceSystem: 'hr',
      event: 'employee-updated',
    })).toEqual([]);
  });
});
