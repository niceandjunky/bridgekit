// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod';
import type {
  SyncBootstrapActivationAction,
  SyncBootstrapActivationRecord,
} from '../../../engine/contracts/sync-persistence.js';
import type {
  HostProcessContribution,
} from '../../../engine/contracts/host-contribution.js';
import type {
  ProcessReaction,
  ProcessReactionContext,
  ProcessReactionTrigger,
} from '../../../engine/contracts/process-reaction.js';
import {
  toLearningEmployeeCreatePayload,
  toLearningEmployeeUpdatePayload,
} from '../entities/employee.js';

const materializationSchema = z.object({
  id: z.number().int().positive(),
  employeeId: z.string().trim().min(1).optional(),
  firstName: z.string().trim().min(1).optional(),
  lastName: z.string().trim().min(1).optional(),
  email: z.email().optional(),
  managerId: z.number().int().positive().optional(),
}).passthrough();

export function parseHrEmployeeSyncSource(
  source: unknown,
): z.infer<typeof materializationSchema> {
  return materializationSchema.parse(source);
}

export interface HrEmployeeSyncAction {
  action: SyncBootstrapActivationAction;
  sourceSystemRecordId: string;
}

const activationRecordSchema = z.object({
  sourceSystemRecordId: z.string().min(1),
  sourcePayload: z.record(z.string(), z.unknown()),
  desiredProjection: z.record(z.string(), z.unknown()),
  targetSystemRecordId: z.string().min(1).optional(),
  deliveredProjection: z.record(z.string(), z.unknown()).optional(),
  sourcePollingRunId: z.string().min(1),
  targetPollingRunId: z.string().min(1),
});
const activationPayloadSchema = z.object({
  records: z.array(activationRecordSchema),
  internalIds: z.record(z.string(), z.string().min(1)),
});

class HrEmployeeSyncToLearningAdapter
  implements ProcessReaction<z.infer<typeof activationPayloadSchema>> {
  public readonly name = 'hr-employee-sync-to-learning';
  public readonly targetSystem = 'learning';

  public prepare(
    trigger: ProcessReactionTrigger,
    _context: ProcessReactionContext,
  ): z.infer<typeof activationPayloadSchema> {
    return activationPayloadSchema.parse(trigger.payload);
  }

  public transform(
    _trigger: ProcessReactionTrigger,
    prepared: z.infer<typeof activationPayloadSchema>,
    _context: ProcessReactionContext,
  ): unknown {
    return createHrEmployeeSyncActions(
      prepared.records,
      new Map(Object.entries(prepared.internalIds)),
    ).map(({ action: { actionIndex: _actionIndex, ...action } }) => action);
  }
}

export function createHrEmployeeSyncToLearningProcess():
  HostProcessContribution {
  return {
    name: 'hr-employee-sync-to-learning',
    sourceSystem: 'hr',
    event: 'employee-bootstrap-activated',
    targetSystem: 'learning',
    entity: 'Employee',
    process: new HrEmployeeSyncToLearningAdapter(),
  };
}

export function createHrEmployeeSyncActions(
  records: readonly SyncBootstrapActivationRecord[],
  internalIds: ReadonlyMap<string, string>,
): HrEmployeeSyncAction[] {
  const recordsBySourceId = new Map(
    records.map((record) => [record.sourceSystemRecordId, record]),
  );
  const targetIdsBySource = new Map(
    records.flatMap((record) =>
      record.targetSystemRecordId === undefined
        ? []
        : [[record.sourceSystemRecordId, record.targetSystemRecordId]]
    ),
  );
  const actions: HrEmployeeSyncAction[] = [];
  const actionIndexesBySource = new Map<string, number>();
  for (const record of orderManagerRecords(records, recordsBySourceId)) {
    const internalId = internalIds.get(record.sourceSystemRecordId);
    if (internalId === undefined) {
      throw new Error(
        `No canonical identity resolved for HR record ` +
          record.sourceSystemRecordId,
      );
    }
    const employee = parseHrEmployeeSyncSource(record.sourcePayload);
    const desiredProjection = projectForDelivery(
      record.desiredProjection,
      targetIdsBySource,
    );
    const managerId = typeof desiredProjection.managerId === 'string'
      ? desiredProjection.managerId
      : undefined;
    const managerSourceRecordId =
      record.desiredProjection.managerId === undefined
        ? undefined
        : String(record.desiredProjection.managerId);
    const managerRecord = managerSourceRecordId === undefined
      ? undefined
      : recordsBySourceId.get(managerSourceRecordId);
    const managerActionIndex = managerSourceRecordId === undefined
      ? undefined
      : actionIndexesBySource.get(managerSourceRecordId);
    const managerInternalId = managerRecord === undefined
      ? undefined
      : internalIds.get(managerRecord.sourceSystemRecordId);
    const relationshipIntents =
      managerActionIndex === undefined || managerInternalId === undefined
        ? undefined
        : [{
            field: 'managerId',
            entityId: 'entity-employee',
            internalId: managerInternalId,
          }];
    const deliveredManagerId =
      cleanProjection(record.deliveredProjection ?? {}).managerId;
    const managerChanged = managerId !== undefined
      ? deliveredManagerId !== managerId
      : deliveredManagerId !== undefined || relationshipIntents !== undefined;
    if (
      record.targetSystemRecordId !== undefined &&
      projectionsEqual(
        desiredProjection,
        record.deliveredProjection,
      )
    ) {
      continue;
    }
    const payload = record.targetSystemRecordId === undefined
      ? toLearningEmployeeCreatePayload({
          systemRecordId: employee.id,
          employeeId: employee.employeeId,
          firstName: employee.firstName,
          lastName: employee.lastName,
          email: employee.email,
          department: typeof record.desiredProjection.department === 'string'
            ? record.desiredProjection.department
            : undefined,
          startDate: typeof record.desiredProjection.startDate === 'string'
            ? record.desiredProjection.startDate
            : undefined,
        }, managerId)
      : toLearningEmployeeUpdatePayload({
          systemRecordId: employee.id,
          ...employeeUpdateProjection(
            desiredProjection,
            record.deliveredProjection,
          ),
        }, managerChanged ? (managerId ?? null) : undefined);
    actions.push({
      sourceSystemRecordId: record.sourceSystemRecordId,
      action: {
        actionIndex: actions.length,
        targetSystem: 'learning',
        transformedPayload: payload,
        operation: record.targetSystemRecordId === undefined
          ? 'learning.createEmployee'
          : 'learning.updateEmployee',
        ...(record.targetSystemRecordId === undefined
          ? {}
          : { targetId: record.targetSystemRecordId }),
        mappingIntent: {
          entityId: 'entity-employee',
          internalId,
          targetSystem: 'learning',
          ...(record.targetSystemRecordId === undefined
            ? {}
            : { externalId: record.targetSystemRecordId }),
          sourceSystem: 'hr',
          sourceExternalId: record.sourceSystemRecordId,
          deliveredProjection: desiredProjection,
          ...(relationshipIntents === undefined
            ? {}
            : { relationshipIntents }),
        },
        ...(managerActionIndex === undefined
          ? {}
          : { dependencyActionIndexes: [managerActionIndex] }),
      } satisfies SyncBootstrapActivationAction,
    });
    actionIndexesBySource.set(record.sourceSystemRecordId, actions.length - 1);
  }
  return actions;
}

function orderManagerRecords(
  records: readonly SyncBootstrapActivationRecord[],
  recordsBySourceId: ReadonlyMap<string, SyncBootstrapActivationRecord>,
): SyncBootstrapActivationRecord[] {
  const ordered: SyncBootstrapActivationRecord[] = [];
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const visit = (record: SyncBootstrapActivationRecord): void => {
    if (visited.has(record.sourceSystemRecordId)) return;
    if (visiting.has(record.sourceSystemRecordId)) {
      throw new Error('Employee manager relationships must be acyclic');
    }
    visiting.add(record.sourceSystemRecordId);
    const managerId = record.desiredProjection.managerId;
    if (managerId !== undefined) {
      const manager = recordsBySourceId.get(String(managerId));
      if (manager !== undefined) visit(manager);
    }
    visiting.delete(record.sourceSystemRecordId);
    visited.add(record.sourceSystemRecordId);
    ordered.push(record);
  };
  for (const record of records) visit(record);
  return ordered;
}

function projectForDelivery(
  projection: Record<string, unknown>,
  targetIdsBySource: ReadonlyMap<string, string>,
): Record<string, unknown> {
  const managerTargetId = projection.managerId === undefined
    ? undefined
    : targetIdsBySource.get(String(projection.managerId));
  return {
    ...projection,
    ...(managerTargetId === undefined
      ? {}
      : { managerId: managerTargetId }),
  };
}

function employeeUpdateProjection(
  desired: Record<string, unknown>,
  delivered: Record<string, unknown> | undefined,
): Record<string, string> {
  const previous = cleanProjection(delivered ?? {});
  return Object.fromEntries(
    Object.entries(desired)
      .filter(([field, value]) =>
        field !== 'managerId' &&
        typeof value === 'string' &&
        previous[field] !== cleanValue(field, value),
      )
      .map(([field, value]) => [field, value as string]),
  );
}

function projectionsEqual(
  desired: Record<string, unknown>,
  delivered: Record<string, unknown> | undefined,
): boolean {
  if (delivered === undefined) return false;
  return JSON.stringify(cleanProjection(desired)) ===
    JSON.stringify(cleanProjection(delivered));
}

function cleanProjection(
  projection: Record<string, unknown>,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(projection)
      .filter(([, value]) => value !== undefined && value !== null)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, value]) => [
        key,
        cleanValue(key, value),
      ]),
  );
}

function cleanValue(field: string, value: unknown): unknown {
  return field === 'employeeId' && typeof value === 'string'
    ? value.trim().toLowerCase()
    : value;
}
