// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import {
  validatePolicies,
  validateRegistry,
} from './registry.js';
import { getPersonEmployeeRegistry } from './contracts/person-employee.registry.js';
import {
  bridgekitSyncSchedules,
  bridgekitSyncPolicies,
  bridgekitSystemRegistry,
} from './contribution.js';

const personEmployeeRegistry = getPersonEmployeeRegistry();

describe('system registry', () => {
  it('declares registered systems without fixing their connection types', () => {
    expect(bridgekitSystemRegistry.app).toEqual({
      enabled: true,
      description: 'Central mapping ledger',
    });
    expect(bridgekitSystemRegistry.hr).not.toHaveProperty('type');
    expect(bridgekitSystemRegistry.learning).not.toHaveProperty('type');
  });

  it('uses System Definitions from the contract registry for HR and Learning', () => {
    expect(bridgekitSystemRegistry.hr).toEqual({
      enabled: personEmployeeRegistry.getSystem('hr').enabled,
      description: personEmployeeRegistry.getSystem('hr').label,
    });
    expect(bridgekitSystemRegistry.learning).toEqual({
      enabled: personEmployeeRegistry.getSystem('learning').enabled,
      description: personEmployeeRegistry.getSystem('learning').label,
    });
  });

  it('always keeps app enabled', () => {
    expect(bridgekitSystemRegistry.app.enabled).toBe(true);
  });

  it('validates the default registry', () => {
    expect(validateRegistry(bridgekitSystemRegistry)).toBe(true);
  });

  it('rejects a registry without enabled app', () => {
    expect(() => validateRegistry({
      app: { enabled: false },
      hr: { enabled: true },
    })).toThrow('APP system must always be enabled');
  });

  it('includes the HR to Learning sync policy', () => {
    expect(bridgekitSyncPolicies).toContainEqual({
      source: 'hr',
      target: 'learning',
      entity: 'Employee',
      fullCoverage: true,
      exclusive: true,
    });
  });

  it('requires bootstrap once for the Employee sync schedule', () => {
    expect(bridgekitSyncSchedules).toContainEqual(expect.objectContaining({
      processName: 'hr-employees-learning',
      bootstrapPolicy: 'required-once',
    }));
  });

  it('validates policies and rejects unknown systems', () => {
    expect(validatePolicies(
      bridgekitSyncPolicies,
      bridgekitSystemRegistry,
    )).toBe(true);
    expect(() => validatePolicies([
      { source: 'hr', target: 'unknown', entity: 'Employee', fullCoverage: false, exclusive: false },
    ], bridgekitSystemRegistry)).toThrow(
      'Sync policy target unknown is not registered',
    );
  });
});
