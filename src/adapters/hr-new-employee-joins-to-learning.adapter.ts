// SPDX-License-Identifier: Apache-2.0
import { AppClientError } from '../webhooks/app-client.js';
import {
  parseHrEmployeeInbound,
  toLearningEmployeeCreatePayload,
  type CanonicalEmployee,
} from '../systems/contracts/person-employee.registry.js';
import type {
  TransformedOperation,
  WebhookAdapter,
  WebhookAdapterContext,
  WebhookTrigger,
} from './registry.js';

interface PreparedEmployee {
  employee: CanonicalEmployee;
  canonicalEmployeeId: string;
  managerLearningId?: string;
}

export class HrNewEmployeeJoinsToLearningAdapter
  implements WebhookAdapter<PreparedEmployee> {
  public readonly name = 'hr-new-employee-joins-to-learning';
  public readonly targetSystem = 'learning';

  public async prepare(
    trigger: WebhookTrigger,
    context: WebhookAdapterContext,
  ): Promise<PreparedEmployee> {
    const employee = parseHrEmployeeInbound(trigger.payload, 'create');
    let managerCanonicalId: string | undefined;
    let managerLearningId: string | undefined;
    if (employee.managerExternalId !== undefined) {
      const resolvedManagerCanonicalId = await context.appClient
        .resolveCanonicalIdentity(
          'entity-employee',
          'hr',
          employee.managerExternalId,
        );
      if (resolvedManagerCanonicalId === null) {
        throw new AppClientError(
          'resolveMapping',
          'MAPPING_NOT_FOUND',
          new Error(
            `No canonical mapping exists for manager ${employee.managerExternalId}`,
          ),
        );
      }
      const resolvedManagerLearningId = await context.appClient.resolveMapping(
        'entity-employee',
        resolvedManagerCanonicalId,
        this.targetSystem,
      );
      if (resolvedManagerLearningId === null) {
        throw new AppClientError(
          'resolveMapping',
          'MAPPING_NOT_FOUND',
          new Error(
            `No Learning mapping exists for manager ${employee.managerExternalId}`,
          ),
        );
      }
      managerCanonicalId = String(resolvedManagerCanonicalId);
      managerLearningId = String(resolvedManagerLearningId);
    }

    toLearningEmployeeCreatePayload(employee, managerLearningId);
    let canonicalEmployeeId = await context.appClient.resolveCanonicalIdentity(
      'entity-employee',
      'hr',
      employee.externalId,
    );
    if (canonicalEmployeeId === null) {
      const person = await context.appClient.createPerson({
        firstName: employee.firstName,
        lastName: employee.lastName,
        email: employee.email,
      });
      const canonicalEmployee = await context.appClient.createEmployee({
        personId: person.id,
        managerEmployeeId: managerCanonicalId,
      });
      canonicalEmployeeId = canonicalEmployee.id;
    }
    return {
      employee,
      canonicalEmployeeId: String(canonicalEmployeeId),
      managerLearningId,
    };
  }

  public transform(
    _trigger: WebhookTrigger,
    prepared: PreparedEmployee,
    _context: WebhookAdapterContext,
  ): TransformedOperation {
    return {
      operation: 'createEmployee',
      payload: toLearningEmployeeCreatePayload(
        prepared.employee,
        prepared.managerLearningId,
      ),
      mappingIntent: {
        entityId: 'entity-employee',
        internalId: prepared.canonicalEmployeeId,
        targetSystem: this.targetSystem,
        sourceSystem: 'hr',
        sourceExternalId: prepared.employee.externalId,
      },
    };
  }
}
