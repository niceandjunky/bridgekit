// SPDX-License-Identifier: Apache-2.0
import type { ActionOperation } from '../engine/contracts/action-operation.js';
import type { SystemConfig } from '../env.js';
import { LearningApiDriver } from './learning-client.js';
import { LearningSqliteDriver } from './learning-sqlite-driver.js';

export type ActionDeliveryConnectionType = 'sqlite' | 'api';

export interface DeliveryRequest {
  targetSystem: string;
  operation: ActionOperation;
  targetId?: string;
  payload: unknown;
  idempotencyKey: string;
}

export interface DeliverySuccess {
  status: 'success';
  externalId?: string;
  transportMetadata?: Readonly<Record<string, unknown>>;
}

export interface DeliveryFailure {
  status: 'retryable_failure' | 'terminal_failure';
  message: string;
  ambiguous?: boolean;
  transportMetadata?: Readonly<Record<string, unknown>>;
}

export type DeliveryOutcome = DeliverySuccess | DeliveryFailure;

export interface ActionDeliveryDriver {
  deliver(request: DeliveryRequest): Promise<DeliveryOutcome>;
}

export interface ActionDeliveryDriverFactoryContext {
  connection: SystemConfig;
  mockOutbound: boolean;
}

export type ActionDeliveryDriverFactory = (
  context: ActionDeliveryDriverFactoryContext,
) => ActionDeliveryDriver;

export interface ActionDeliveryDriverContribution {
  name: string;
  system: string;
  connectionType: ActionDeliveryConnectionType;
  requiredRuntimeConfiguration: readonly string[];
  factory: ActionDeliveryDriverFactory;
}

export class ActionDeliveryDriverRegistry {
  private readonly drivers = new Map<string, ActionDeliveryDriver>();

  public register(
    system: string,
    connectionType: ActionDeliveryConnectionType,
    driver: ActionDeliveryDriver,
  ): this {
    this.drivers.set(driverKey(system, connectionType), driver);
    return this;
  }

  public resolve(
    system: string,
    connectionType: ActionDeliveryConnectionType,
  ): ActionDeliveryDriver {
    const driver = this.drivers.get(driverKey(system, connectionType));
    if (!driver) {
      throw new Error(
        `No Action Delivery Driver registered for ${system}/${connectionType}`,
      );
    }
    return driver;
  }

  public has(
    system: string,
    connectionType: ActionDeliveryConnectionType,
  ): boolean {
    return this.drivers.has(driverKey(system, connectionType));
  }
}

export function createActionDeliveryDriverRegistry(
  contributions: readonly ActionDeliveryDriverContribution[],
  systemConnections: Readonly<Record<string, SystemConfig>>,
  mockOutbound = false,
): ActionDeliveryDriverRegistry {
  const registry = new ActionDeliveryDriverRegistry();
  for (const contribution of contributions) {
    const connection = systemConnections[contribution.system];
    if (
      connection === undefined ||
      connection.type !== contribution.connectionType
    ) {
      continue;
    }
    const missingConfiguration = contribution.requiredRuntimeConfiguration
      .filter((field) => {
        const value = (connection as unknown as Record<string, unknown>)[field];
        return typeof value !== 'string' || value.length === 0;
      });
    if (missingConfiguration.length > 0) {
      throw new Error(
        `Driver ${contribution.name} requires runtime configuration: ${missingConfiguration.join(', ')}`,
      );
    }
    const driver = contribution.factory({ connection, mockOutbound });
    if (typeof driver.deliver !== 'function') {
      throw new Error(
        `Driver ${contribution.name} factory must return an Action Delivery Driver`,
      );
    }
    registry.register(
      contribution.system,
      contribution.connectionType,
      driver,
    );
  }
  return registry;
}

export function createCompatibilityActionDeliveryDriverContributions(
): readonly ActionDeliveryDriverContribution[] {
  return [
    {
      name: 'learning-api',
      system: 'learning',
      connectionType: 'api',
      requiredRuntimeConfiguration: ['apiUrl', 'apiToken'],
      factory: ({ connection, mockOutbound }) => {
        if (connection.type !== 'api') {
          throw new Error('Learning API Driver requires an api connection');
        }
        return new LearningApiDriver({
          baseUrl: connection.apiUrl,
          token: connection.apiToken,
          mockOutbound,
        });
      },
    },
    {
      name: 'learning-sqlite',
      system: 'learning',
      connectionType: 'sqlite',
      requiredRuntimeConfiguration: ['connectionString'],
      factory: ({ connection }) => {
        if (connection.type !== 'sqlite') {
          throw new Error('Learning SQLite Driver requires a sqlite connection');
        }
        return new LearningSqliteDriver({
          connectionString: connection.connectionString,
        });
      },
    },
  ];
}

function driverKey(
  system: string,
  connectionType: ActionDeliveryConnectionType,
): string {
  return `${system}/${connectionType}`;
}
