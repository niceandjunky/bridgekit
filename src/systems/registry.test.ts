// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import {
  SYSTEM_REGISTRY,
  SYNC_POLICIES,
  validatePolicies,
  validateRegistry,
} from './registry.js';
import { getPersonEmployeeRegistry } from './contracts/person-employee.registry.js';

const personEmployeeRegistry = getPersonEmployeeRegistry();

describe('system registry', () => {
  it('declares registered systems without fixing their connection types', () => {
    expect(SYSTEM_REGISTRY.app).toEqual({
      enabled: true,
      description: 'Central mapping ledger',
    });
    expect(SYSTEM_REGISTRY.hr).not.toHaveProperty('type');
    expect(SYSTEM_REGISTRY.learning).not.toHaveProperty('type');
  });

  it('uses System Definitions from the contract registry for HR and Learning', () => {
    expect(SYSTEM_REGISTRY.hr).toEqual({
      enabled: personEmployeeRegistry.getSystem('hr').enabled,
      description: personEmployeeRegistry.getSystem('hr').label,
    });
    expect(SYSTEM_REGISTRY.learning).toEqual({
      enabled: personEmployeeRegistry.getSystem('learning').enabled,
      description: personEmployeeRegistry.getSystem('learning').label,
    });
  });

  it('always keeps app enabled', () => {
    expect(SYSTEM_REGISTRY.app.enabled).toBe(true);
  });

  it('validates the default registry', () => {
    expect(validateRegistry()).toBe(true);
  });

  it('rejects a registry without enabled app', () => {
    expect(() => validateRegistry({
      app: { enabled: false },
      hr: { enabled: true },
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
