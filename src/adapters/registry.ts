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

const registry: AdapterRegistry = {
  // HR system adapters
  hr: {
    'new-employee-joins': [new HrNewEmployeeJoinsToLearningAdapter()],
    'employee-updated': [new HrEmployeeUpdatedToLearningAdapter()],
    'employee-role-changed': [],
    'employee-left': [],
    'employee-rehired': [],
  },
  // Recruitment system adapters (placeholder for future)
  // recruitment: {
  //   'candidate-applied': [],
  //   'candidate-rejected': [],
  // },
};

/**
 * Find adapters for a given (system, event) combination.
 * Adapters are sorted by targetSystem then name; each receives a zero-based actionIndex.
 * Returns an empty array if no adapters are registered.
 *
 * @param system The source system (e.g., 'hr', 'recruitment')
 * @param event The event type (e.g., 'new-employee-joins')
 * @returns Matched adapters with their stable action indexes
 */
export function findAdapters(system: string, event: string): MatchedAdapter[] {
  const adapters = registry[system]?.[event] ?? [];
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
  if (!registry[system]) {
    registry[system] = {};
  }
  if (!registry[system][event]) {
    registry[system][event] = [];
  }
  registry[system][event].push(adapter);
}
