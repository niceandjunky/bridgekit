// SPDX-License-Identifier: Apache-2.0
import type {
  SyncScheduleDefinition,
} from '@niceandjunky/bridgekit-engine';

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

export const bridgekitSyncSchedules: readonly SyncScheduleDefinition[] = [{
  processName: 'hr-employees-learning',
  sourceSystem: 'hr',
  eventType: 'sync-schedule',
  bootstrapPolicy: 'required-once',
  recurrence: {
    type: 'daily',
    localTime: '01:00',
  },
  timeZone: 'UTC',
}];

export function validateRegistry(
  registry: Readonly<Record<string, SystemRegistryEntry>>,
): true {
  if (!registry.app || registry.app.enabled !== true) {
    throw new Error('APP system must always be enabled');
  }

  return true;
}

export function validatePolicies(
  policies: readonly SyncPolicy[],
  registry: Readonly<Record<string, SystemRegistryEntry>>,
): true {
  for (const policy of policies) {
    if (!registry[policy.source]) {
      throw new Error(`Sync policy source ${policy.source} is not registered`);
    }
    if (!registry[policy.target]) {
      throw new Error(`Sync policy target ${policy.target} is not registered`);
    }
  }

  return true;
}
