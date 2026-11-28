// SPDX-License-Identifier: Apache-2.0
export interface PollingRecord {
  id: string;
  externalId: string;
  identifier: string | null;
  payload: unknown;
}

export interface PollingPersistence {
  readonly open: boolean;
  ensurePollingEntities(): void;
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
  ): void;
  failPollingRun(pollingRunId: string, message: string): void;
}
