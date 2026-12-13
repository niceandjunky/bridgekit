// SPDX-License-Identifier: Apache-2.0

export type EngineSyncOccurrenceRecoveryPlan =
  | {
      readonly kind: 'CREATE';
      readonly occurrence: {
        readonly occurrenceAt: string;
        readonly owner: string;
        readonly leaseExpiresAt: string;
        readonly nextDueAt: string;
      };
    }
  | {
      readonly kind: 'PRESERVE';
      readonly schedule: {
        readonly processName: string;
        readonly nextDueAt: string;
      };
    }
  | {
      readonly kind: 'RESUME';
      readonly attachment: {
        readonly processName: string;
        readonly runId: string;
      };
      readonly lease: {
        readonly runId: string;
        readonly owner: string;
        readonly now: Date;
        readonly expiresAt: string;
        readonly processName: string;
      };
    };

export function planEngineSyncOccurrenceRecovery(input: {
  readonly existingRunId: string | undefined;
  readonly completedAt: string | null | undefined;
  readonly processName: string;
  readonly occurrenceAt: string;
  readonly owner: string;
  readonly now: Date;
  readonly leaseExpiresAt: string;
  readonly nextDueAt: string;
}): EngineSyncOccurrenceRecoveryPlan {
  if (input.existingRunId === undefined) {
    return {
      kind: 'CREATE',
      occurrence: {
        occurrenceAt: input.occurrenceAt,
        owner: input.owner,
        leaseExpiresAt: input.leaseExpiresAt,
        nextDueAt: input.nextDueAt,
      },
    };
  }
  if (input.completedAt !== null) {
    return {
      kind: 'PRESERVE',
      schedule: {
        processName: input.processName,
        nextDueAt: input.nextDueAt,
      },
    };
  }
  return {
    kind: 'RESUME',
    attachment: {
      processName: input.processName,
      runId: input.existingRunId,
    },
    lease: {
      runId: input.existingRunId,
      owner: input.owner,
      now: input.now,
      expiresAt: input.leaseExpiresAt,
      processName: input.processName,
    },
  };
}

export interface EngineSyncOccurrenceRecoveryEffects<Result> {
  create(
    occurrence: Extract<
      EngineSyncOccurrenceRecoveryPlan,
      { kind: 'CREATE' }
    >['occurrence'],
  ): Result;
  preserve(
    schedule: Extract<
      EngineSyncOccurrenceRecoveryPlan,
      { kind: 'PRESERVE' }
    >['schedule'],
  ): void;
  attach(
    attachment: Extract<
      EngineSyncOccurrenceRecoveryPlan,
      { kind: 'RESUME' }
    >['attachment'],
  ): void;
  resume(
    lease: Extract<
      EngineSyncOccurrenceRecoveryPlan,
      { kind: 'RESUME' }
    >['lease'],
  ): Result;
}

export function executeSyncEngineOccurrenceRecovery<Result>(
  plan: EngineSyncOccurrenceRecoveryPlan,
  effects: EngineSyncOccurrenceRecoveryEffects<Result>,
): Result | undefined {
  switch (plan.kind) {
    case 'CREATE':
      return effects.create(plan.occurrence);
    case 'PRESERVE':
      effects.preserve(plan.schedule);
      return undefined;
    case 'RESUME':
      effects.attach(plan.attachment);
      return effects.resume(plan.lease);
  }
}

export interface AsyncEngineSyncOccurrenceRecoveryEffects<Result> {
  create(
    occurrence: Extract<
      EngineSyncOccurrenceRecoveryPlan,
      { kind: 'CREATE' }
    >['occurrence'],
  ): Promise<Result>;
  preserve(
    schedule: Extract<
      EngineSyncOccurrenceRecoveryPlan,
      { kind: 'PRESERVE' }
    >['schedule'],
  ): Promise<void>;
  attach(
    attachment: Extract<
      EngineSyncOccurrenceRecoveryPlan,
      { kind: 'RESUME' }
    >['attachment'],
  ): Promise<void>;
  resume(
    lease: Extract<
      EngineSyncOccurrenceRecoveryPlan,
      { kind: 'RESUME' }
    >['lease'],
  ): Promise<Result>;
}

export interface EngineSyncOccurrenceRecoveryTransitionEffects<Result> {
  create(
    occurrence: Extract<
      EngineSyncOccurrenceRecoveryPlan,
      { kind: 'CREATE' }
    >['occurrence'],
  ): Result | Promise<Result>;
  preserve(
    schedule: Extract<
      EngineSyncOccurrenceRecoveryPlan,
      { kind: 'PRESERVE' }
    >['schedule'],
  ): void | Promise<void>;
  attach(
    attachment: Extract<
      EngineSyncOccurrenceRecoveryPlan,
      { kind: 'RESUME' }
    >['attachment'],
  ): void | Promise<void>;
  resume(
    lease: Extract<
      EngineSyncOccurrenceRecoveryPlan,
      { kind: 'RESUME' }
    >['lease'],
  ): Result | Promise<Result>;
}

export function executeEngineSyncOccurrenceRecoveryTransition<Result>(
  input: Parameters<typeof planEngineSyncOccurrenceRecovery>[0],
  effects: EngineSyncOccurrenceRecoveryTransitionEffects<Result>,
): Result | Promise<Result | undefined> | undefined {
  const plan = planEngineSyncOccurrenceRecovery(input);
  if (plan.kind === 'CREATE') {
    return effects.create(plan.occurrence);
  }
  if (plan.kind === 'PRESERVE') {
    const preserved = effects.preserve(plan.schedule);
    return isPromiseLike(preserved)
      ? preserved.then(() => undefined)
      : undefined;
  }
  const attached = effects.attach(plan.attachment);
  return isPromiseLike(attached)
    ? attached.then(() => effects.resume(plan.lease))
    : effects.resume(plan.lease);
}

export async function executeAsyncEngineSyncOccurrenceRecovery<Result>(
  plan: EngineSyncOccurrenceRecoveryPlan,
  effects: AsyncEngineSyncOccurrenceRecoveryEffects<Result>,
): Promise<Result | undefined> {
  switch (plan.kind) {
    case 'CREATE':
      return effects.create(plan.occurrence);
    case 'PRESERVE':
      await effects.preserve(plan.schedule);
      return undefined;
    case 'RESUME':
      await effects.attach(plan.attachment);
      return effects.resume(plan.lease);
  }
}

function isPromiseLike<Result>(
  value: Result | Promise<Result>,
): value is Promise<Result> {
  return typeof value === 'object' &&
    value !== null &&
    'then' in value;
}
