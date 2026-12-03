// SPDX-License-Identifier: Apache-2.0
export interface PollingRecord {
  id: string;
  externalId: string;
  identifier: string | null;
  mappingExternalIdAliases: readonly string[];
  identityProjection: Readonly<Record<string, unknown>>;
  transferProjection: Readonly<Record<string, unknown>>;
  sourceRepresentation: unknown;
  observationMetadata: Readonly<Record<string, unknown>>;
}

export interface PollingSystemRegistration {
  readonly id: string;
  readonly name: string;
  readonly connectionType: string;
}

export interface PollingEntityRegistration {
  readonly id: string;
  readonly name: string;
  readonly schema: unknown;
}

export interface PollingSnapshotPersistence {
  readonly open: boolean;
  ensurePollingEntities(
    system: PollingSystemRegistration,
    entity: PollingEntityRegistration,
  ): void;
  getCompletedPollingRun(
    systemId: string,
    entityId: string,
    syncRunId: string,
  ): { pollingRunId: string; recordCount: number } | undefined;
}

export interface PollingPersistence extends PollingSnapshotPersistence {
  beginPollingRun(
    pollingRunId: string,
    systemId: string,
    entityId: string,
  ): void;
  completePollingRun(
    pollingRunId: string,
    systemId: string,
    entityId: string,
    syncRunId: string,
    records: readonly PollingRecord[],
    options?: { preserveMappings?: boolean },
  ): string;
  failPollingRun(pollingRunId: string, message: string): void;
}
