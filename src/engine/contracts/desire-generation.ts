// SPDX-License-Identifier: Apache-2.0
export interface DesireObservation {
  entityId: string;
  internalId?: string;
  sourceSystemId: string;
  sourceExternalId: string;
  targetSystemId: string;
  sourceVersion?: string;
  observedAt: string;
  completeSnapshot: boolean;
  desiredSignature: string;
}

export interface DesireObservationResult {
  accepted: boolean;
  generation: number;
  superseded: boolean;
}

export interface DesireActionIdentity {
  transactionId: string;
  actionIndex: number;
  entityId: string;
  internalId: string;
  sourceSystemId: string;
  sourceExternalId: string;
  targetSystemId: string;
  generation: number;
}

export interface DesireGenerationPersistence {
  recordDesireObservation(
    observation: DesireObservation,
  ): DesireObservationResult;
  linkActionToDesire(identity: DesireActionIdentity): void;
  linkActionToCurrentDesire(
    transactionId: string,
    actionIndex: number,
    entityId: string,
    internalId: string,
    targetSystemId: string,
  ): void;
  isActionEligibleForDelivery(actionId: string): boolean;
}

export function sourceVersionFromObservation(
  observation: Readonly<Record<string, unknown>> | undefined,
): string | undefined {
  if (observation === undefined) return undefined;
  const value =
    observation.sourceVersion
    ?? observation.version
    ?? observation.updatedAt
    ?? observation.updated_at;
  if (typeof value === 'string' && value.trim() !== '') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return undefined;
}

export function compareSourceVersions(
  incoming: string,
  current: string,
): -1 | 0 | 1 {
  const incomingDate = Date.parse(incoming);
  const currentDate = Date.parse(current);
  if (Number.isFinite(incomingDate) && Number.isFinite(currentDate)) {
    return incomingDate < currentDate
      ? -1
      : incomingDate > currentDate
        ? 1
        : 0;
  }
  if (/^-?\d+$/.test(incoming) && /^-?\d+$/.test(current)) {
    const comparison = BigInt(incoming) < BigInt(current)
      ? -1
      : BigInt(incoming) > BigInt(current)
        ? 1
        : 0;
    return comparison;
  }
  return incoming < current ? -1 : incoming > current ? 1 : 0;
}

