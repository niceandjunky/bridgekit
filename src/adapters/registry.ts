// SPDX-License-Identifier: Apache-2.0
/**
 * Webhook Adapter Registry
 * 
 * Central registry mapping (system, event) combinations to adapter handlers.
 * This is the routing table for domain-specific business logic.
 * 
 * Example:
 *   findAdapters('hr', 'new-employee-joins') -> [EmployeeOnboardingAdapter]
 *   findAdapters('recruitment', 'candidate-applied') -> [CandidateAdapter]
 *   findAdapters('unknown', 'unknown') -> []
 */

import type { AppClient } from '../webhooks/app-client.js';
import type { PersonProjection } from '../db/database.js';
import { HrEmployeeUpdatedToLearningAdapter } from './hr-employee-updated-to-learning.adapter.js';
import { HrNewEmployeeJoinsToLearningAdapter } from './hr-new-employee-joins-to-learning.adapter.js';
import { getPersonEmployeeRegistry } from '../systems/contracts/person-employee.registry.js';
import type { ContractRegistry } from '../systems/contracts/types.js';

export interface WebhookTrigger {
  transactionId: string;
  system: string;
  event: string;
  payload: unknown;
}

export interface WebhookAdapterContext {
  transactionId: string;
  system: string;
  event: string;
  actionIndex: number;
  targetSystem: string;
  appClient: AppClient;
}

export interface MappingIntent {
  entityId: string;
  internalId: string;
  targetSystem: string;
  externalId?: string;
  sourceSystem?: string;
  sourceExternalId?: string;
}

export type DeferredMappingIntent = Omit<MappingIntent, 'internalId'>;

export interface CanonicalEmployeeMaterializationIntent {
  entityId: 'entity-employee';
  sourceSystem: string;
  sourceExternalId: string;
  person: PersonProjection;
  managerEmployeeId?: string;
}

export type TargetOperation = 'createEmployee' | 'updateEmployee';

export type TransformedOperation = {
  payload: unknown;
} & (
  | {
    operation: Extract<TargetOperation, 'createEmployee'>;
    mappingIntent?: MappingIntent;
    materializationIntent?: never;
  }
  | {
    operation: Extract<TargetOperation, 'createEmployee'>;
    mappingIntent: DeferredMappingIntent;
    materializationIntent: CanonicalEmployeeMaterializationIntent;
  }
  | {
    operation: Extract<TargetOperation, 'updateEmployee'>;
    targetId: string;
    mappingIntent?: never;
    materializationIntent?: never;
  }
);

export interface WebhookAdapter<Prepared = unknown> {
  name: string;
  targetSystem: string;
  prepare(trigger: WebhookTrigger, context: WebhookAdapterContext): Promise<Prepared>;
  transform(
    trigger: WebhookTrigger,
    prepared: Prepared,
    context: WebhookAdapterContext,
  ): TransformedOperation;
}

export interface MatchedAdapter {
  adapter: WebhookAdapter;
  actionIndex: number;
}

type AdapterRegistry = Record<string, Record<string, WebhookAdapter[]>>;
const dynamicRegistry: AdapterRegistry = {};
const defaultRegistries = new WeakMap<ContractRegistry, AdapterRegistry>();

function getDefaultRegistry(contractRegistry: ContractRegistry): AdapterRegistry {
  const existing = defaultRegistries.get(contractRegistry);
  if (existing !== undefined) {
    return existing;
  }
  const registry: AdapterRegistry = {
    hr: {
      'new-employee-joins': [
        new HrNewEmployeeJoinsToLearningAdapter(contractRegistry),
      ],
      'employee-updated': [
        new HrEmployeeUpdatedToLearningAdapter(contractRegistry),
      ],
      'employee-role-changed': [],
      'employee-left': [],
      'employee-rehired': [],
    },
  };
  defaultRegistries.set(contractRegistry, registry);
  return registry;
}

/**
 * Find adapters for a given (system, event) combination.
 * Adapters are sorted by targetSystem then name; each receives a zero-based actionIndex.
 * Returns an empty array if no adapters are registered.
 *
 * @param system The source system (e.g., 'hr', 'recruitment')
 * @param event The event type (e.g., 'new-employee-joins')
 * @returns Matched adapters with their stable action indexes
 */
export function findAdapters(
  system: string,
  event: string,
  contractRegistry: ContractRegistry = getPersonEmployeeRegistry(),
): MatchedAdapter[] {
  const defaultRegistry = getDefaultRegistry(contractRegistry);
  const adapters = [
    ...(defaultRegistry[system]?.[event] ?? []),
    ...(dynamicRegistry[system]?.[event] ?? []),
  ];
  return [...adapters]
    .sort((a, b) =>
      a.targetSystem.localeCompare(b.targetSystem) || a.name.localeCompare(b.name),
    )
    .map((adapter, actionIndex) => ({ adapter, actionIndex }));
}

/**
 * Register an adapter for a (system, event) combination.
 * Useful for dynamic registration at startup.
 * 
 * @param system The source system
 * @param event The event type
 * @param adapter The adapter instance
 */
export function registerAdapter(system: string, event: string, adapter: WebhookAdapter): void {
  if (!dynamicRegistry[system]) {
    dynamicRegistry[system] = {};
  }
  if (!dynamicRegistry[system][event]) {
    dynamicRegistry[system][event] = [];
  }
  dynamicRegistry[system][event].push(adapter);
}
