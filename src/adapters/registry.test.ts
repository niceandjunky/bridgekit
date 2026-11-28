// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import {
  createProcessReactionRegistry,
  findAdapters,
} from './registry.js';

describe('adapter registry', () => {
  it('composes the legacy HR Process Reactions into an injected registry', () => {
    const registry = createProcessReactionRegistry();

    expect(registry.find({
      sourceSystem: 'hr',
      event: 'new-employee-joins',
    }).map(({ reaction }) => reaction.name)).toEqual([
      'hr-new-employee-joins-to-learning',
    ]);
    expect(registry.find({
      sourceSystem: 'hr',
      event: 'employee-updated',
    }).map(({ reaction }) => reaction.name)).toEqual([
      'hr-employee-updated-to-learning',
    ]);
  });

  it('preserves the legacy adapter lookup during the expansion phase', () => {
    expect(
      findAdapters('hr', 'new-employee-joins').map(({ adapter }) => adapter.name),
    ).toEqual(['hr-new-employee-joins-to-learning']);
  });
});
