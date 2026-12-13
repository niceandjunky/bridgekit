// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod';

const localTimeSchema = z.string().regex(
  /^(?:[01]\d|2[0-3]):[0-5]\d$/,
  'Daily schedules require a local time in HH:mm format',
);

export const syncRecurrenceSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('hourly'),
    minute: z.number().int().min(0).max(59),
  }),
  z.object({
    type: z.literal('daily'),
    localTime: localTimeSchema,
  }),
]);

export const syncScheduleDefinitionSchema = z.object({
  processName: z.string().min(1),
  sourceSystem: z.string().min(1),
  eventType: z.string().min(1).default('sync-schedule'),
  bootstrapPolicy: z.enum(['none', 'required-once']).default('none'),
  recurrence: syncRecurrenceSchema,
  timeZone: z.string().min(1),
  enabled: z.boolean().default(true),
});

export type SyncRecurrence = z.infer<typeof syncRecurrenceSchema>;
export type SyncScheduleDefinition = z.input<
  typeof syncScheduleDefinitionSchema
>;

export interface SyncScheduleRegistration {
  processName: string;
  sourceSystem: string;
  eventType: string;
  bootstrapPolicy: 'none' | 'required-once';
  revision: string;
  recurrence: SyncRecurrence;
  timeZone: string;
  enabled: boolean;
  nextDueAt: string;
  lastOccurrenceAt?: string;
  activeRunId?: string;
}

export type SyncScheduleRegistrar = (
  input: SyncScheduleDefinition,
  now: Date,
) => SyncScheduleRegistration;

export interface SyncRunClaim {
  id: string;
  processName: string;
  scheduledOccurrenceAt: string;
  triggerId: string;
  phase:
    | 'PENDING_POLL'
    | 'POLLING'
    | 'RECONCILING'
    | 'ACTIONS_READY'
    | 'COMPLETE'
    | 'PARTIAL'
    | 'FAILED';
  attempts: number;
  leaseOwner: string;
  leaseExpiresAt: string;
}

export interface SyncClaimProcessResult {
  pollingRunId: string;
  reconciliation: {
    sourceSystemId: string;
    targetSystemId: string;
    entityId: string;
    matchedCount: number;
    unmappedCount: number;
    pendingManualReviewCount: number;
    status: 'SUCCESS' | 'PARTIAL';
    policySatisfied: boolean;
  };
}

export interface SyncScheduleAdvancementOptions {
  owner: string;
  now?: Date;
  clock?: () => Date;
  leaseDurationMs?: number;
  processClaim: (
    claim: SyncRunClaim,
    signal: AbortSignal,
  ) => Promise<SyncClaimProcessResult | undefined>;
}

export type SyncScheduleAdvancementOutcome =
  | {
      status: 'IDLE';
      processName: string;
    }
  | {
      status: 'BOOTSTRAP_GATED';
      processName: string;
    }
  | {
      status: 'DOWNSTREAM_ACTIVE';
      processName: string;
      runId: string;
      scheduledOccurrenceAt: string;
      triggerId: string;
    }
  | {
      status: 'ACTIONS_READY';
      processName: string;
      runId: string;
      scheduledOccurrenceAt: string;
      triggerId: string;
      attempts: number;
    }
  | {
      status: 'LEASE_LOST';
      processName: string;
      runId: string;
    }
  | {
      status: 'RETRY_RELEASED';
      processName: string;
      runId: string;
      scheduledOccurrenceAt: string;
      triggerId: string;
      attempts: number;
      errorCategory: string;
    };
