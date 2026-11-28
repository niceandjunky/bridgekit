// SPDX-License-Identifier: Apache-2.0
import {
  hrSystemDefinition,
  learningSystemDefinition,
} from './contracts/person-employee.registry.js';

export interface SystemRegistryEntry {
  enabled: boolean;
  description?: string;
}

export interface SyncPolicy {
  source: string;
  target: string;
  entity: string;
  fullCoverage: boolean;
  exclusive: boolean;
}

export const SYSTEM_REGISTRY: Readonly<Record<string, SystemRegistryEntry>> = {
  app: {
    enabled: true,
    description: 'Central mapping ledger',
  },
  hr: {
    enabled: hrSystemDefinition.enabled,
    description: hrSystemDefinition.label,
  },
  learning: {
    enabled: learningSystemDefinition.enabled,
    description: learningSystemDefinition.label,
  },
  crm: {
    enabled: false,
    description: 'CRM system',
  },
};

export const SYNC_POLICIES: readonly SyncPolicy[] = [
  {
    source: 'hr',
    target: 'learning',
    entity: 'Employee',
    fullCoverage: true,
    exclusive: true,
  },
  {
    source: 'hr',
    target: 'crm',
    entity: 'Employee',
    fullCoverage: false,
    exclusive: false,
  },
];

export function validateRegistry(
  registry: Readonly<Record<string, SystemRegistryEntry>> = SYSTEM_REGISTRY,
): true {
  if (!registry.app || registry.app.enabled !== true) {
    throw new Error('APP system must always be enabled');
  }

  return true;
}

export function validatePolicies(
  policies: readonly SyncPolicy[] = SYNC_POLICIES,
  registry: Readonly<Record<string, SystemRegistryEntry>> = SYSTEM_REGISTRY,
): true {
  for (const policy of policies) {
    if (!registry[policy.source]) {
      throw new Error(`SYNC_POLICIES source ${policy.source} is not in SYSTEM_REGISTRY`);
    }
    if (!registry[policy.target]) {
      throw new Error(`SYNC_POLICIES target ${policy.target} is not in SYSTEM_REGISTRY`);
    }
  }

  return true;
}
