// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod';

export type ActionOperation = string;

export interface ActionOperationContract {
  readonly operation: string;
  readonly processOutputSchema: z.ZodType;
  readonly driverInputSchema: z.ZodType;
}

export class ActionOperationContractError extends Error {
  public constructor(message: string, public readonly operation?: string) {
    super(message);
    this.name = 'ActionOperationContractError';
  }
}

export class ActionOperationRegistry {
  private readonly contracts = new Map<string, ActionOperationContract>();

  public register(contract: ActionOperationContract): this {
    if (contract.operation.trim().length === 0) {
      throw new ActionOperationContractError(
        'INVALID_OPERATION: operation identifier must not be empty',
      );
    }
    if (this.contracts.has(contract.operation)) {
      throw new ActionOperationContractError(
        `DUPLICATE_OPERATION: ${contract.operation}`,
        contract.operation,
      );
    }
    this.contracts.set(contract.operation, contract);
    return this;
  }

  public validateProcessOutput(input: unknown): void {
    const operation = readOperation(input, 'Process output');
    this.validate(operation, 'processOutputSchema', input, 'INVALID_PROCESS_OUTPUT');
  }

  public validateDriverInput(input: unknown): void {
    const operation = readOperation(input, 'Driver input');
    this.validate(operation, 'driverInputSchema', input, 'INVALID_DRIVER_INPUT');
  }

  private validate(
    operation: string,
    schemaKey: 'processOutputSchema' | 'driverInputSchema',
    input: unknown,
    category: string,
  ): void {
    const contract = this.contracts.get(operation);
    if (contract === undefined) {
      throw new ActionOperationContractError(
        `UNREGISTERED_OPERATION: ${operation}`,
        operation,
      );
    }
    const result = contract[schemaKey].safeParse(input);
    if (!result.success) {
      throw new ActionOperationContractError(
        `${category}: ${operation}: ${z.prettifyError(result.error)}`,
        operation,
      );
    }
  }
}

const defaultRegistry = new ActionOperationRegistry()
  .register({
    operation: 'createEmployee',
    processOutputSchema: employeeOperationProcessSchema('createEmployee'),
    driverInputSchema: employeeOperationDriverSchema('createEmployee'),
  })
  .register({
    operation: 'updateEmployee',
    processOutputSchema: employeeOperationProcessSchema('updateEmployee')
      .extend({ targetId: z.string().min(1) }),
    driverInputSchema: employeeOperationDriverSchema('updateEmployee')
      .extend({ targetId: z.string().min(1) }),
  });

export function getActionOperationRegistry(): ActionOperationRegistry {
  return defaultRegistry;
}

export function registerActionOperation(
  contract: ActionOperationContract,
): ActionOperationRegistry {
  return defaultRegistry.register(contract);
}

function employeeOperationProcessSchema(operation: string): z.ZodObject {
  return z.object({
    operation: z.literal(operation),
    payload: z.unknown(),
  }).passthrough();
}

function employeeOperationDriverSchema(operation: string): z.ZodObject {
  return z.object({
    targetSystem: z.string().min(1),
    operation: z.literal(operation),
    payload: z.unknown(),
    idempotencyKey: z.string().min(1),
  }).passthrough();
}

function readOperation(input: unknown, boundary: string): string {
  if (
    typeof input !== 'object'
    || input === null
    || !('operation' in input)
    || typeof input.operation !== 'string'
    || input.operation.length === 0
  ) {
    throw new ActionOperationContractError(
      `INVALID_OPERATION: ${boundary} is missing a non-empty operation identifier`,
    );
  }
  return input.operation;
}
