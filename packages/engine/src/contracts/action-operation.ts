// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod';

export type ActionOperation = string;
const namespacedOperationPattern =
  /^[A-Za-z][A-Za-z0-9_-]*(?:[.:/][A-Za-z0-9][A-Za-z0-9_-]*)+$/;

export const serializableActionOperationContractSchema = z.object({
  operation: z.string(),
  processOutputSchema: z.record(z.string(), z.unknown()),
  driverInputSchema: z.record(z.string(), z.unknown()),
}).strict();

export type SerializableActionOperationContract =
  z.infer<typeof serializableActionOperationContractSchema>;
export type ActionOperationContract = SerializableActionOperationContract;

export class ActionOperationContractError extends Error {
  public constructor(message: string, public readonly operation?: string) {
    super(message);
    this.name = 'ActionOperationContractError';
  }
}

export class ActionOperationRegistry {
  private readonly contracts = new Map<string, {
    definition: SerializableActionOperationContract;
    processOutputSchema: z.ZodType;
    driverInputSchema: z.ZodType;
  }>();

  public register(contract: ActionOperationContract): this {
    const parsed = serializableActionOperationContractSchema.safeParse(contract);
    if (!parsed.success) {
      throw new ActionOperationContractError(
        `INVALID_CONTRACT: ${z.prettifyError(parsed.error)}`,
        readOptionalOperation(contract),
      );
    }
    if (!namespacedOperationPattern.test(parsed.data.operation)) {
      throw new ActionOperationContractError(
        `INVALID_OPERATION: ${parsed.data.operation} must be namespaced`,
      );
    }
    try {
      return this.add(parsed.data);
    } catch (error) {
      if (error instanceof ActionOperationContractError) throw error;
      throw new ActionOperationContractError(
        `INVALID_CONTRACT: ${parsed.data.operation}: ${
          error instanceof Error ? error.message : String(error)
        }`,
        parsed.data.operation,
      );
    }
  }

  private add(contract: ActionOperationContract): this {
    if (this.contracts.has(contract.operation)) {
      throw new ActionOperationContractError(
        `DUPLICATE_OPERATION: ${contract.operation}`,
        contract.operation,
      );
    }
    this.contracts.set(contract.operation, {
      definition: {
        ...contract,
      },
      processOutputSchema: z.fromJSONSchema(
        contract.processOutputSchema,
      ),
      driverInputSchema: z.fromJSONSchema(
        contract.driverInputSchema,
      ),
    });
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

  public serialize(): SerializableActionOperationContract[] {
    return [...this.contracts.values()].map(({ definition }) => definition);
  }

  public static deserialize(
    contracts: readonly SerializableActionOperationContract[],
  ): ActionOperationRegistry {
    const registry = new ActionOperationRegistry();
    for (const contract of contracts) {
      registry.register(contract);
    }
    return registry;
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

export function registerActionOperationContributions(
  registry: ActionOperationRegistry,
  contributions: readonly ActionOperationContract[],
): void {
  for (const operation of contributions) {
    registry.register(operation);
  }
}

function readOptionalOperation(input: unknown): string | undefined {
  if (
    typeof input !== 'object'
    || input === null
    || !('operation' in input)
    || typeof input.operation !== 'string'
  ) {
    return undefined;
  }
  return input.operation;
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
