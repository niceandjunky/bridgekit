// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import {
  SYSTEM_REGISTRY,
  SYNC_POLICIES,
  validatePolicies,
  validateRegistry,
} from './registry.js';

describe('system registry', () => {
  it('declares app, hr, and learning with the required database types', () => {
    expect(SYSTEM_REGISTRY.app).toEqual({
      type: 'sqlite',
      enabled: true,
      description: 'Central mapping ledger',
    });
    expect(SYSTEM_REGISTRY.hr.type).toBe('postgres');
    expect(SYSTEM_REGISTRY.learning.type).toBe('mysql');
  });

  it('always keeps app enabled', () => {
    expect(SYSTEM_REGISTRY.app.enabled).toBe(true);
  });

  it('validates the default registry', () => {
    expect(validateRegistry()).toBe(true);
  });

  it('rejects a registry without enabled app', () => {
    expect(() => validateRegistry({
      app: { type: 'sqlite', enabled: false },
      hr: { type: 'postgres', enabled: true },
    })).toThrow('APP system must always be enabled');
  });

  it('includes the HR to Learning sync policy', () => {
    expect(SYNC_POLICIES).toContainEqual({
      source: 'hr',
      target: 'learning',
      entity: 'Employee',
      fullCoverage: true,
      exclusive: true,
    });
  });

  it('validates policies and rejects unknown systems', () => {
    expect(validatePolicies()).toBe(true);
    expect(() => validatePolicies([
      { source: 'hr', target: 'unknown', entity: 'Employee', fullCoverage: false, exclusive: false },
    ])).toThrow('SYNC_POLICIES target unknown is not in SYSTEM_REGISTRY');
  });
});
