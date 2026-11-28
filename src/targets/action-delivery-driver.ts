// SPDX-License-Identifier: Apache-2.0
import type { ActionOperation } from '../engine/contracts/action-operation.js';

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

function driverKey(
  system: string,
  connectionType: ActionDeliveryConnectionType,
): string {
  return `${system}/${connectionType}`;
}
