// SPDX-License-Identifier: Apache-2.0

import type {
  PollingDriver,
  SystemConnection,
} from '@niceandjunky/bridgekit-engine';

export type PollingConnectionType = 'sqlite' | 'api';

export interface PollingDriverSelection {
  readonly system: string;
  readonly connectionType: PollingConnectionType;
  readonly driverId: string;
}

export interface PollingDriverFactoryContext {
  readonly connection: SystemConnection;
  readonly mockOutbound: boolean;
}

export interface PollingDriverContribution
  extends PollingDriverSelection {
  readonly create: (
    context?: PollingDriverFactoryContext,
  ) => PollingDriver<Record<string, unknown>>;
}

export interface PollingDriverRegistry {
  resolve(
    selection: PollingDriverSelection,
    context?: PollingDriverFactoryContext,
  ): PollingDriver<Record<string, unknown>>;
  get(
    selection: PollingDriverSelection,
    context?: PollingDriverFactoryContext,
  ): PollingDriver<Record<string, unknown>> | undefined;
}

export function createPollingDriverRegistry(
  contributions: readonly PollingDriverContribution[],
): PollingDriverRegistry {
  const contributionsBySelection = new Map<
    string,
    PollingDriverContribution
  >();
  const driversBySelection = new Map<
    string,
    PollingDriver<Record<string, unknown>>
  >();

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

export function selectionKey(selection: PollingDriverSelection): string {
  return `${selection.system}\u0000${selection.connectionType}\u0000${selection.driverId}`;
}
