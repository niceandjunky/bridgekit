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
import type { ContractRegistry } from '../../contracts/types.js';
import {
  toLearningEmployeeUpdatePayload,
} from '../entities/employee.js';

interface PreparedEmployeeUpdate {
  update: CanonicalEmployee;
  canonicalEmployeeId: string;
  learningEmployeeId: string;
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
    const canonicalEmployeeId = await context.appClient
      .resolveCanonicalIdentity(
        'entity-employee',
        'hr',
        String(update.systemRecordId),
      );
    if (canonicalEmployeeId === null) {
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
      canonicalEmployeeId,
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
        canonicalEmployeeId: String(canonicalEmployeeId),
        learningEmployeeId: String(learningEmployeeId),
      };
    }

    const managerCanonicalId = await context.appClient.resolveCanonicalIdentity(
      'entity-employee',
      'hr',
      String(update.managerSystemRecordId),
    );
    if (managerCanonicalId === null) {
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
      managerCanonicalId,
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
      canonicalEmployeeId: String(canonicalEmployeeId),
      learningEmployeeId: String(learningEmployeeId),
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
