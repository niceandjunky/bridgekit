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

export interface WebhookAdapterContext {
  system: string;
  event: string;
  transactionId: string;
  appClient: AppClient;
  targetSystem: string;
}

export interface WebhookAdapter {
  name: string;
  targetSystem?: string;
  handle(payload: unknown, context: WebhookAdapterContext): Promise<void>;
}

type AdapterRegistry = Record<string, Record<string, WebhookAdapter[]>>;

const registry: AdapterRegistry = {
  // HR system adapters
  hr: {
    'new-employee-joins': [],
    'employee-updated': [],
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
 * Returns an empty array if no adapters are registered.
 * 
 * @param system The source system (e.g., 'hr', 'recruitment')
 * @param event The event type (e.g., 'new-employee-joins')
 * @returns Array of adapters to execute, or empty array if none found
 */
export function findAdapters(system: string, event: string): WebhookAdapter[] {
  if (!registry[system]) {
    return [];
  }
  if (!registry[system][event]) {
    return [];
  }
  return registry[system][event] || [];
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
