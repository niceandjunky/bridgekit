// SPDX-License-Identifier: Apache-2.0
import type { ActionOperation } from './action-operation.js';
import { z } from 'zod';

export type ActionDeliveryConnectionType = 'sqlite' | 'api';

export interface SqliteSystemConnection {
  type: 'sqlite';
  connectionString: string;
}

export interface ApiSystemConnection {
  type: 'api';
  apiUrl: string;
  apiToken: string;
}

export type SystemConnection = SqliteSystemConnection | ApiSystemConnection;
export type SystemConnections = Readonly<Record<string, SystemConnection>>;
export type SystemConnectionAvailability = Readonly<Record<
  string,
  | { status: 'connected' }
  | { status: 'unavailable'; error: string }
>>;

export const systemConnectionsSchema = z.record(
  z.string(),
  z.discriminatedUnion('type', [
    z.object({
      type: z.literal('api'),
      apiUrl: z.url(),
      apiToken: z.string().min(1),
    }).strict(),
    z.object({
      type: z.literal('sqlite'),
      connectionString: z.string().min(1),
    }).strict(),
  ]),
);

export const systemConnectionAvailabilitySchema = z.record(
  z.string(),
  z.discriminatedUnion('status', [
    z.object({ status: z.literal('connected') }).strict(),
    z.object({
      status: z.literal('unavailable'),
      error: z.string().min(1),
    }).strict(),
  ]),
);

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
  retryHint?: Readonly<{ retryAfterMs: number }>;
  transportMetadata?: Readonly<Record<string, unknown>>;
}

export type DeliveryOutcome = DeliverySuccess | DeliveryFailure;

export interface ActionDeliveryDriver {
  deliver(request: DeliveryRequest): Promise<DeliveryOutcome>;
}

export interface ActionDeliveryDriverFactoryContext {
  connection: SystemConnection;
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
  systemConnections: SystemConnections,
  mockOutbound = false,
): ActionDeliveryDriverRegistry {
  const registry = new ActionDeliveryDriverRegistry();
  const missingConfigurationFailures = new Map<string, {
    system: string;
    connectionType: ActionDeliveryConnectionType;
    driverName: string;
    fields: string[];
  }>();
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
        const key = driverKey(
          contribution.system,
          contribution.connectionType,
        );
        missingConfigurationFailures.set(key, {
          system: contribution.system,
          connectionType: contribution.connectionType,
          driverName: contribution.name,
          fields: missingConfiguration,
        });
        continue;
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
  for (const [
    ,
    { system, connectionType, driverName, fields },
  ] of missingConfigurationFailures) {
    if (!registry.has(system, connectionType)) {
      throw new Error(
        `Driver ${driverName} requires runtime configuration: ${fields.join(', ')}`,
      );
    }
  }
  return registry;
}

function driverKey(
  system: string,
  connectionType: ActionDeliveryConnectionType,
): string {
  return `${system}/${connectionType}`;
}
