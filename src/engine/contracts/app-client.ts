// SPDX-License-Identifier: Apache-2.0
export type AppIdentifier = string | number;

export type AppClientErrorReason =
  | 'MAPPING_NOT_FOUND'
  | 'DATABASE_UNAVAILABLE'
  | 'CONSTRAINT_VIOLATION';

export class AppClientError extends Error {
  public readonly cause: unknown;

  public constructor(
    public readonly operation:
      | 'resolveCanonicalIdentity'
      | 'resolveMapping'
      | 'replaceMapping'
      | 'archiveMapping'
      | 'archiveMappingByExternalId'
      | 'createPerson'
      | 'loadPerson'
      | 'updatePersonProjection'
      | 'createEmployee'
      | 'loadEmployee'
      | 'updateEmployeeProjection'
      | 'softDeletePerson'
      | 'softDeleteEmployee',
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
