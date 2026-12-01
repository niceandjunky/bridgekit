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
  hrNewEmployeeJoinsEvent,
} from '../../hr/events/employee.js';
import type { ContractRegistry } from '../../../engine/contracts/contract-types.js';
import {
  toLearningEmployeeCreatePayload,
} from '../entities/employee.js';
import {
  resolveHrEmployeeIdentity,
  resolveHrManagerIdentity,
} from './hr-employee-identity.js';

interface PreparedEmployee {
  employee: CanonicalEmployee;
  canonicalEmployeeId?: string;
  needsHrMappingRekey?: boolean;
  managerCanonicalId?: string;
  managerLearningId?: string;
  needsManagerHrMappingRekey?: boolean;
}

export class HrNewEmployeeJoinsToLearningAdapter
  implements ProcessReaction<PreparedEmployee> {
  public readonly name = 'hr-new-employee-joins-to-learning';
  public readonly targetSystem = 'learning';

  public constructor(
    private readonly contractRegistry?: ContractRegistry,
  ) {}

  public async prepare(
    trigger: ProcessReactionTrigger,
    context: ProcessReactionContext,
  ): Promise<PreparedEmployee> {
    const employee = parseHrEmployeeInbound(
      trigger.payload,
      'create',
      this.contractRegistry,
    );
    let managerCanonicalId: string | undefined;
    let managerLearningId: string | undefined;
    let needsManagerHrMappingRekey = false;
    if (employee.managerSystemRecordId !== undefined) {
      const resolvedManagerIdentity = await resolveHrManagerIdentity(
        context.appClient,
        employee.managerSystemRecordId,
        employee.legacyManagerEmployeeId,
      );
      if (resolvedManagerIdentity === null) {
        throw new AppClientError(
          'resolveMapping',
          'MAPPING_NOT_FOUND',
          new Error(
            `No canonical mapping exists for manager ${employee.managerSystemRecordId}`,
          ),
        );
      }
      const resolvedManagerLearningId = await context.appClient.resolveMapping(
        'entity-employee',
        resolvedManagerIdentity.canonicalId,
        this.targetSystem,
      );
      if (resolvedManagerLearningId === null) {
        throw new AppClientError(
          'resolveMapping',
          'MAPPING_NOT_FOUND',
          new Error(
            `No Learning mapping exists for manager ${employee.managerSystemRecordId}`,
          ),
        );
      }
      managerCanonicalId = resolvedManagerIdentity.canonicalId;
      needsManagerHrMappingRekey =
        resolvedManagerIdentity.needsMappingRekey;
      managerLearningId = String(resolvedManagerLearningId);
    }

    toLearningEmployeeCreatePayload(employee, managerLearningId);
    const resolvedIdentity = await resolveHrEmployeeIdentity(
      context.appClient,
      employee,
    );
    return {
      employee,
      ...(resolvedIdentity === null
        ? {}
        : {
            canonicalEmployeeId: resolvedIdentity.canonicalId,
            needsHrMappingRekey: resolvedIdentity.needsMappingRekey,
          }),
      ...(managerCanonicalId === undefined ? {} : { managerCanonicalId }),
      needsManagerHrMappingRekey,
      managerLearningId,
    };
  }

  public transform(
    _trigger: ProcessReactionTrigger,
    prepared: PreparedEmployee,
    _context: ProcessReactionContext,
  ) {
    const operation = {
      operation: 'learning.createEmployee',
      desireIntent: {
        entityId: 'entity-employee',
        ...(prepared.canonicalEmployeeId === undefined
          ? {}
          : { internalId: prepared.canonicalEmployeeId }),
        sourceSystem: 'hr',
        sourceExternalId: String(prepared.employee.systemRecordId),
        ...(prepared.employee.sourceVersion === undefined
          ? {}
          : { sourceVersion: prepared.employee.sourceVersion }),
      },
      ...(prepared.canonicalEmployeeId === undefined ||
        prepared.employee.employeeId === undefined
        ? {}
        : {
            projectionIntent: {
              entity: 'Employee',
              internalId: prepared.canonicalEmployeeId,
              projection: { employeeId: prepared.employee.employeeId },
            },
          }),
      payload: toLearningEmployeeCreatePayload(
        prepared.employee,
        prepared.managerLearningId,
      ),
    } as const;
    const mappingIntent = {
      entityId: 'entity-employee',
      targetSystem: this.targetSystem,
      sourceSystem: 'hr',
      sourceExternalId: String(prepared.employee.systemRecordId),
    };
    const mappingRekeyIntents = [
      ...(prepared.needsHrMappingRekey === true &&
        prepared.canonicalEmployeeId !== undefined
        ? [{
            entityId: 'entity-employee',
            internalId: prepared.canonicalEmployeeId,
            system: 'hr',
            externalId: String(prepared.employee.systemRecordId),
          }]
        : []),
      ...(prepared.needsManagerHrMappingRekey === true &&
        prepared.managerCanonicalId !== undefined &&
        prepared.employee.managerSystemRecordId !== undefined
        ? [{
            entityId: 'entity-employee',
            internalId: prepared.managerCanonicalId,
            system: 'hr',
            externalId: String(prepared.employee.managerSystemRecordId),
          }]
        : []),
    ];
    if (prepared.canonicalEmployeeId !== undefined) {
      return {
        ...operation,
        mappingIntent: {
          ...mappingIntent,
          internalId: prepared.canonicalEmployeeId,
        },
        ...(mappingRekeyIntents.length > 0 ? { mappingRekeyIntents } : {}),
      };
    }
    return {
      ...operation,
      ...(mappingRekeyIntents.length > 0 ? { mappingRekeyIntents } : {}),
      mappingIntent,
      materializationIntent: {
        entityId: 'entity-employee',
        sourceSystem: 'hr',
        sourceExternalId: String(prepared.employee.systemRecordId),
        ...(prepared.employee.employeeId === undefined
          ? {}
          : { employeeId: prepared.employee.employeeId }),
        person: {
          firstName: prepared.employee.firstName,
          lastName: prepared.employee.lastName,
          email: prepared.employee.email,
        },
        ...(prepared.managerCanonicalId === undefined
          ? {}
          : { managerEmployeeId: prepared.managerCanonicalId }),
      },
    };
  }
}

export function createHrNewEmployeeJoinsToLearningProcess(
  contractRegistry?: ContractRegistry,
): HostProcessContribution {
  return {
    name: 'hr-new-employee-joins-to-learning',
    ...hrNewEmployeeJoinsEvent,
    targetSystem: 'learning',
    entity: 'Employee',
    process: new HrNewEmployeeJoinsToLearningAdapter(contractRegistry),
  };
}

export const hrNewEmployeeJoinsToLearningProcess =
  createHrNewEmployeeJoinsToLearningProcess();
