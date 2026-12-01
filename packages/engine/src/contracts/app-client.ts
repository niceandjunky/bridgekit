// SPDX-License-Identifier: Apache-2.0
export type AppIdentifier = string | number;

export type AppClientErrorReason =
  | 'MAPPING_NOT_FOUND'
  | 'DATABASE_UNAVAILABLE'
  | 'CONSTRAINT_VIOLATION';

export class AppClientError extends Error {
  public readonly cause: unknown;

  public constructor(
    public readonly operation: string,
    public readonly reason: AppClientErrorReason,
    cause: unknown,
  ) {
    super(
      `AppClient ${operation} failed (${reason}): ${
        cause instanceof Error ? cause.message : String(cause)
      }`,
    );
    this.name = 'AppClientError';
    this.cause = cause;
  }
}

export function isAppClientError(error: unknown): error is AppClientError {
  if (error instanceof AppClientError) return true;
  if (typeof error !== 'object' || error === null) return false;
  const candidate = error as {
    name?: unknown;
    operation?: unknown;
    reason?: unknown;
  };
  return candidate.name === 'AppClientError'
    && typeof candidate.operation === 'string'
    && (
      candidate.reason === 'MAPPING_NOT_FOUND'
      || candidate.reason === 'DATABASE_UNAVAILABLE'
      || candidate.reason === 'CONSTRAINT_VIOLATION'
    );
}

export interface ProcessReactionAppClient {
  resolveCanonicalIdentity(
    entityId: AppIdentifier,
    systemId: string,
    externalId: AppIdentifier,
  ): Promise<AppIdentifier | null>;
  resolveMapping(
    entityId: AppIdentifier,
    internalId: AppIdentifier,
    targetSystem: string,
  ): Promise<AppIdentifier | null>;
}
