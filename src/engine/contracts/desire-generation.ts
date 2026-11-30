// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod';

const observationMetadataSchema = z.object({
  sourceVersion: z.union([z.string(), z.number()]).optional(),
  version: z.union([z.string(), z.number()]).optional(),
  updatedAt: z.string().optional(),
  updated_at: z.string().optional(),
  observedAt: z.string().optional(),
}).loose();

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
  const parsed = observationMetadataSchema.safeParse(observation);
  if (!parsed.success) return undefined;
  const value =
    parsed.data.sourceVersion
    ?? parsed.data.version
    ?? parsed.data.updatedAt
    ?? parsed.data.updated_at;
  if (typeof value === 'string' && value.trim() !== '') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return undefined;
}

export function parseObservationMetadata(
  value: string | null | undefined,
): Record<string, unknown> | undefined {
  if (value === null || value === undefined) return undefined;
  const parsedJson = JSON.parse(value) as unknown;
  const parsed = observationMetadataSchema.safeParse(parsedJson);
  if (!parsed.success) {
    throw new Error(z.prettifyError(parsed.error));
  }
  return parsed.data;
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

