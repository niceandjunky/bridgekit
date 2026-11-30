// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod';

const sourceVersionSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('timestamp'),
    value: z.string().refine(
      (value) => Number.isFinite(Date.parse(value)),
      'Expected a valid timestamp',
    ),
  }),
  z.object({
    kind: z.literal('integer'),
    value: z.string().regex(/^-?\d+$/),
  }),
]);

const observationMetadataSchema = z.object({
  sourceVersion: z.union([
    sourceVersionSchema,
    z.string(),
    z.number(),
  ]).optional(),
  version: z.union([z.string(), z.number()]).optional(),
  updatedAt: z.string().optional(),
  updated_at: z.string().optional(),
  observedAt: z.string().optional(),
}).loose();

export type SourceVersion = z.infer<typeof sourceVersionSchema>;

export interface DesireObservation {
  entityId: string;
  internalId?: string;
  sourceSystemId: string;
  sourceExternalId: string;
  targetSystemId: string;
  sourceVersion?: SourceVersion;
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
): SourceVersion | undefined {
  if (observation === undefined) return undefined;
  const parsed = observationMetadataSchema.safeParse(observation);
  if (!parsed.success) {
    throw new Error(z.prettifyError(parsed.error));
  }
  const metadata = parsed.data;
  if (
    metadata.sourceVersion !== undefined &&
    typeof metadata.sourceVersion === 'object'
  ) {
    return metadata.sourceVersion;
  }
  if (metadata.version !== undefined) {
    const value = String(metadata.version).trim();
    if (!/^-?\d+$/.test(value)) {
      throw new Error('Observation version must be an integer');
    }
    return { kind: 'integer', value };
  }
  const timestamp = metadata.updatedAt ?? metadata.updated_at;
  if (timestamp !== undefined) {
    if (!Number.isFinite(Date.parse(timestamp))) {
      throw new Error('Observation updatedAt must be a timestamp');
    }
    return { kind: 'timestamp', value: timestamp };
  }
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
  incoming: SourceVersion,
  current: SourceVersion,
): -1 | 0 | 1 {
  const parsedIncoming = sourceVersionSchema.parse(incoming);
  const parsedCurrent = sourceVersionSchema.parse(current);
  if (parsedIncoming.kind !== parsedCurrent.kind) {
    throw new Error(
      `Cannot compare source versions of kind ${parsedIncoming.kind} and ${parsedCurrent.kind}`,
    );
  }
  if (
    parsedIncoming.kind === 'timestamp' &&
    parsedCurrent.kind === 'timestamp'
  ) {
    const incomingTimestamp = Date.parse(parsedIncoming.value);
    const currentTimestamp = Date.parse(parsedCurrent.value);
    return incomingTimestamp < currentTimestamp
      ? -1
      : incomingTimestamp > currentTimestamp
        ? 1
        : 0;
  }
  if (
    parsedIncoming.kind === 'integer' &&
    parsedCurrent.kind === 'integer'
  ) {
    const comparison =
      BigInt(parsedIncoming.value) < BigInt(parsedCurrent.value)
      ? -1
      : BigInt(parsedIncoming.value) > BigInt(parsedCurrent.value)
        ? 1
        : 0;
    return comparison;
  }
  return 0;
}

