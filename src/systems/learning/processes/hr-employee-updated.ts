// SPDX-License-Identifier: Apache-2.0
import type {
  HostProcessContribution,
} from '../../../engine/contracts/host-contribution.js';
import {
  AppClientError,
} from '../../../engine/contracts/app-client.js';
import type {
  ProcessReaction,
  ProcessReactionContext,
  ProcessReactionTrigger,
} from '../../../engine/contracts/process-reaction.js';
import {
  parseHrEmployeeInbound,
  type CanonicalEmployee,
} from '../../hr/events/employee.js';
import {
  hrEmployeeUpdatedEvent,
} from '../../hr/events/employee.js';
import type { ContractRegistry } from '../../../engine/contracts/contract-types.js';
import {
  toLearningEmployeeUpdatePayload,
} from '../entities/employee.js';
import {
  resolveHrEmployeeIdentity,
  resolveHrManagerIdentity,
} from './hr-employee-identity.js';

interface PreparedEmployeeUpdate {
  update: CanonicalEmployee;
  canonicalEmployeeId: string;
  needsHrMappingRekey: boolean;
  needsManagerHrMappingRekey: boolean;
  learningEmployeeId: string;
  managerCanonicalId?: string;
  managerLearningId?: string;
}

export class HrEmployeeUpdatedToLearningAdapter
  implements ProcessReaction<PreparedEmployeeUpdate> {
  public readonly name = 'hr-employee-updated-to-learning';
  public readonly targetSystem = 'learning';

  public constructor(
    private readonly contractRegistry?: ContractRegistry,
  ) {}

  public async prepare(
    trigger: ProcessReactionTrigger,
    context: ProcessReactionContext,
  ): Promise<PreparedEmployeeUpdate> {
    const update = parseHrEmployeeInbound(
      trigger.payload,
      'update',
      this.contractRegistry,
    );
    const resolvedIdentity = await resolveHrEmployeeIdentity(
      context.appClient,
      update,
    );
    if (resolvedIdentity === null) {
      throw new AppClientError(
        'resolveMapping',
        'MAPPING_NOT_FOUND',
        new Error(
          `No canonical mapping exists for employee ${update.systemRecordId}`,
        ),
      );
    }
    const learningEmployeeId = await context.appClient.resolveMapping(
      'entity-employee',
      resolvedIdentity.canonicalId,
      this.targetSystem,
    );
    if (learningEmployeeId === null) {
      throw new AppClientError(
        'resolveMapping',
        'MAPPING_NOT_FOUND',
        new Error(
          `No Learning mapping exists for employee ${update.systemRecordId}`,
        ),
      );
    }
    if (update.managerSystemRecordId === undefined) {
      return {
        update,
        canonicalEmployeeId: resolvedIdentity.canonicalId,
        needsHrMappingRekey: resolvedIdentity.needsMappingRekey,
        needsManagerHrMappingRekey: false,
        learningEmployeeId: String(learningEmployeeId),
      };
    }

    const resolvedManagerIdentity = await resolveHrManagerIdentity(
      context.appClient,
      update.managerSystemRecordId,
      update.legacyManagerEmployeeId,
    );
    if (resolvedManagerIdentity === null) {
      throw new AppClientError(
        'resolveMapping',
        'MAPPING_NOT_FOUND',
        new Error(
          `No canonical mapping exists for manager ${update.managerSystemRecordId}`,
        ),
      );
    }
    const managerLearningId = await context.appClient.resolveMapping(
      'entity-employee',
      resolvedManagerIdentity.canonicalId,
      this.targetSystem,
    );
    if (managerLearningId === null) {
      throw new AppClientError(
        'resolveMapping',
        'MAPPING_NOT_FOUND',
        new Error(
          `No Learning mapping exists for manager ${update.managerSystemRecordId}`,
        ),
      );
    }

    return {
      update,
      canonicalEmployeeId: resolvedIdentity.canonicalId,
      needsHrMappingRekey: resolvedIdentity.needsMappingRekey,
      needsManagerHrMappingRekey: resolvedManagerIdentity.needsMappingRekey,
      learningEmployeeId: String(learningEmployeeId),
      managerCanonicalId: resolvedManagerIdentity.canonicalId,
      managerLearningId: String(managerLearningId),
    };
  }

  public transform(
    _trigger: ProcessReactionTrigger,
    prepared: PreparedEmployeeUpdate,
    _context: ProcessReactionContext,
  ) {
    return {
      operation: 'learning.updateEmployee',
      targetId: prepared.learningEmployeeId,
      desireIntent: {
        entityId: 'entity-employee',
        internalId: prepared.canonicalEmployeeId,
        sourceSystem: 'hr',
        sourceExternalId: String(prepared.update.systemRecordId),
        ...(prepared.update.sourceVersion === undefined
          ? {}
          : { sourceVersion: prepared.update.sourceVersion }),
      },
      ...((prepared.needsHrMappingRekey ||
        prepared.needsManagerHrMappingRekey) ? {
          mappingRekeyIntents: [
            ...(prepared.needsHrMappingRekey ? [{
              entityId: 'entity-employee',
              internalId: prepared.canonicalEmployeeId,
              system: 'hr',
              externalId: String(prepared.update.systemRecordId),
            }] : []),
            ...(prepared.needsManagerHrMappingRekey &&
              prepared.managerCanonicalId !== undefined &&
              prepared.update.managerSystemRecordId !== undefined
              ? [{
                  entityId: 'entity-employee',
                  internalId: prepared.managerCanonicalId,
                  system: 'hr',
                  externalId: String(prepared.update.managerSystemRecordId),
                }]
              : []),
          ],
        } : {}),
      ...(prepared.update.employeeId === undefined ? {} : {
        projectionIntent: {
          entity: 'Employee',
          internalId: prepared.canonicalEmployeeId,
          projection: { employeeId: prepared.update.employeeId },
        },
      }),
      payload: toLearningEmployeeUpdatePayload(
        prepared.update,
        prepared.managerLearningId,
      ),
    };
  }
}

export function createHrEmployeeUpdatedToLearningProcess(
  contractRegistry?: ContractRegistry,
): HostProcessContribution {
  return {
    name: 'hr-employee-updated-to-learning',
    ...hrEmployeeUpdatedEvent,
    targetSystem: 'learning',
    entity: 'Employee',
    process: new HrEmployeeUpdatedToLearningAdapter(contractRegistry),
  };
}

export const hrEmployeeUpdatedToLearningProcess =
  createHrEmployeeUpdatedToLearningProcess();
