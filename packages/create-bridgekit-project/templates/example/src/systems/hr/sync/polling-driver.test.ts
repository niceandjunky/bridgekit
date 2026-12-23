// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from 'vitest';
import {
  createPollingDriverRegistry,
  type PollingDriverContribution,
} from './polling-driver.js';

describe('Polling Driver registry', () => {
  it('resolves exact selections and reuses a lazily constructed Adapter', () => {
    const factory = vi.fn(() => ({
      pollPage: vi.fn(async () => ({
        records: [],
        nextCheckpoint: undefined,
      })),
    }));
    const contribution: PollingDriverContribution = {
      system: 'hr',
      connectionType: 'sqlite',
      driverId: 'sqlite',
      create: factory,
    };
    const factoryContext = { transport: 'fixture' };
    const registry = createPollingDriverRegistry(
      [contribution],
      factoryContext,
    );

    expect(registry.resolve({
      system: 'hr',
      connectionType: 'sqlite',
      driverId: 'sqlite',
    })).toBe(registry.resolve({
      system: 'hr',
      connectionType: 'sqlite',
      driverId: 'sqlite',
    }));
    expect(factory).toHaveBeenCalledOnce();
    expect(factory).toHaveBeenCalledWith(factoryContext);
  });

  it('rejects duplicate and missing exact selections', () => {
    const contribution: PollingDriverContribution = {
      system: 'hr',
      connectionType: 'sqlite',
      driverId: 'sqlite',
      create: () => ({ pollPage: async () => ({ records: [] }) }),
    };

    expect(() =>
      createPollingDriverRegistry([contribution, contribution]),
    ).toThrow('Duplicate Polling Driver contribution');
    expect(() =>
      createPollingDriverRegistry([]).resolve({
        system: 'hr',
        connectionType: 'sqlite',
        driverId: 'sqlite',
      }),
    ).toThrow('No Polling Driver contribution');
  });
});
