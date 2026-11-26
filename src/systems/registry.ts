// SPDX-License-Identifier: Apache-2.0
export type DatabaseType = 'sqlite' | 'postgres' | 'mysql' | 'mariadb';

export interface SystemRegistryEntry {
  type: DatabaseType;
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
    type: 'sqlite',
    enabled: true,
    description: 'Central mapping ledger',
  },
  hr: {
    type: 'postgres',
    enabled: true,
    description: 'HR system (Zellis)',
  },
  learning: {
    type: 'mysql',
    enabled: true,
    description: 'Learning LMS',
  },
  crm: {
    type: 'mysql',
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

  for (const [name, system] of Object.entries(registry)) {
    if (!['sqlite', 'postgres', 'mysql', 'mariadb'].includes(system.type)) {
      throw new Error(`Invalid database type for system ${name}: ${system.type}`);
    }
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
