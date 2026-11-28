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

import type { PersonProjection } from '../db/database.js';
import { HrEmployeeUpdatedToLearningAdapter } from './hr-employee-updated-to-learning.adapter.js';
import { HrNewEmployeeJoinsToLearningAdapter } from './hr-new-employee-joins-to-learning.adapter.js';
import { getPersonEmployeeRegistry } from '../systems/contracts/person-employee.registry.js';
import type { ContractRegistry } from '../systems/contracts/types.js';
import type { ActionOperation } from '../engine/contracts/action-operation.js';
import {
  ProcessReactionRegistry,
  type ProcessReaction,
  type ProcessReactionContext,
  type ProcessReactionTrigger,
} from '../engine/contracts/process-reaction.js';
import type {
  HostProcessContribution,
} from '../engine/contracts/host-contribution.js';

export type WebhookTrigger = ProcessReactionTrigger;

export type WebhookAdapterContext = ProcessReactionContext;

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

export type TargetOperation = ActionOperation;

export type TransformedOperation = {
  payload: unknown;
} & (
  | {
    operation: TargetOperation;
    mappingIntent?: MappingIntent;
    materializationIntent?: never;
    targetId?: string;
  }
  | {
    operation: TargetOperation;
    mappingIntent: DeferredMappingIntent;
    materializationIntent: CanonicalEmployeeMaterializationIntent;
    targetId?: never;
  }
);

export type WebhookAdapter<Prepared = unknown> = ProcessReaction<Prepared>;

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

export function createProcessReactionRegistry(
  contractRegistry: ContractRegistry = getPersonEmployeeRegistry(),
): ProcessReactionRegistry {
  const registry = new ProcessReactionRegistry();
  registerAdapterContributions(registry, getDefaultRegistry(contractRegistry));
  registerAdapterContributions(registry, dynamicRegistry);
  return registry;
}

export function registerProcessReactionContributions(
  registry: ProcessReactionRegistry,
  contributions: readonly HostProcessContribution[],
): void {
  for (const contribution of contributions) {
    if (contribution.targetSystem === undefined) {
      throw new Error(
        `Process Reaction ${contribution.name} requires a target System`,
      );
    }
    const processReaction = contribution.process;
    registry.register({
      sourceSystem: contribution.sourceSystem,
      event: contribution.event,
    }, {
      name: contribution.name,
      targetSystem: contribution.targetSystem,
      prepare: (trigger, context) =>
        processReaction.prepare(trigger, context),
      transform: (trigger, prepared, context) =>
        processReaction.transform(trigger, prepared, context),
    });
  }
}

function registerAdapterContributions(
  registry: ProcessReactionRegistry,
  contributions: AdapterRegistry,
): void {
  for (const [system, events] of Object.entries(contributions)) {
    for (const [event, adapters] of Object.entries(events)) {
      for (const adapter of adapters) {
        registry.register({ sourceSystem: system, event }, adapter);
      }
    }
  }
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
