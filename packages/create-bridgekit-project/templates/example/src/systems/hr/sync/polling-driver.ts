// SPDX-License-Identifier: Apache-2.0

import type {
  DatabaseAdapterSession,
  SystemConnection,
} from '@niceandjunky/bridgekit-engine';

export type PollingConnectionType = 'sqlite' | 'api';

export type PollingCheckpoint = unknown;

export interface PollingDriverPage {
  readonly records: readonly Record<string, unknown>[];
  readonly nextCheckpoint?: PollingCheckpoint;
  readonly diagnostics?: NormalizedPollingDiagnostic;
}

export interface NormalizedPollingDiagnostic {
  readonly classification: 'retryable' | 'terminal';
  readonly httpStatus?: number;
  readonly reason?: string;
  readonly retryHintMs?: number;
  readonly delaySource?: 'server' | 'vendor' | 'fallback';
  readonly nextAttemptAt?: string;
}

export interface PollingFailure {
  readonly classification: 'retryable' | 'terminal';
  readonly diagnostic: NormalizedPollingDiagnostic;
  readonly message: string;
}

export interface PollingDriver {
  pollPage(
    checkpoint?: PollingCheckpoint,
  ):
    | PollingDriverPage
    | Promise<PollingDriverPage>;
}

export interface PollingDriverSelection {
  readonly system: string;
  readonly connectionType: PollingConnectionType;
  readonly driverId: string;
}

export interface PollingDriverFactoryContext {
  readonly connection: SystemConnection;
  readonly mockOutbound: boolean;
  readonly databaseSession?: DatabaseAdapterSession;
}

export interface PollingDriverContribution
  extends PollingDriverSelection {
  readonly create: (context?: PollingDriverFactoryContext) => PollingDriver;
}

export interface PollingDriverRegistry {
  resolve(
    selection: PollingDriverSelection,
    context?: PollingDriverFactoryContext,
  ): PollingDriver;
  get(
    selection: PollingDriverSelection,
    context?: PollingDriverFactoryContext,
  ): PollingDriver | undefined;
}

export function createPollingDriverRegistry(
  contributions: readonly PollingDriverContribution[],
): PollingDriverRegistry {
  const contributionsBySelection = new Map<
    string,
    PollingDriverContribution
  >();
  const driversBySelection = new Map<string, PollingDriver>();

  for (const contribution of contributions) {
    const key = selectionKey(contribution);
    if (contributionsBySelection.has(key)) {
      throw new Error(
        `Duplicate Polling Driver contribution: ${key}`,
      );
    }
    contributionsBySelection.set(key, contribution);
  }

  return {
    resolve(selection, context) {
      const key = selectionKey(selection);
      const contribution = contributionsBySelection.get(key);
      if (contribution === undefined) {
        throw new Error(
          `No Polling Driver contribution: ${key}`,
        );
      }
      let driver = driversBySelection.get(key);
      if (driver === undefined) {
        driver = contribution.create(context);
        driversBySelection.set(key, driver);
      }
      return driver;
    },
    get(selection, context) {
      const key = selectionKey(selection);
      if (!contributionsBySelection.has(key)) {
        return undefined;
      }
      let driver = driversBySelection.get(key);
      if (driver === undefined) {
        const contribution = contributionsBySelection.get(key);
        if (contribution === undefined) {
          return undefined;
        }
        driver = contribution.create(context);
        driversBySelection.set(key, driver);
      }
      return driver;
    },
  };
}

export type PollingDriverPageResult = PollingDriverPage;
export type HrPollingDriver = PollingDriver;
export type HrPollingDriverRegistry = PollingDriverRegistry;
export type HrPollingDriverSelection = PollingDriverSelection;
export type PollingDriverContributionRegistration =
  PollingDriverContribution;

export function selectionKey(selection: PollingDriverSelection): string {
  return `${selection.system}\u0000${selection.connectionType}\u0000${selection.driverId}`;
}
