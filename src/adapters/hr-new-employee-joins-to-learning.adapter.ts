// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod';
import { AppClientError } from '../webhooks/app-client.js';
import type {
  TransformedOperation,
  WebhookAdapter,
  WebhookAdapterContext,
  WebhookTrigger,
} from './registry.js';

const identifierSchema = z.union([z.string(), z.number()]).transform(String);

const employeeEventSchema = z.object({
  data: z.object({
    employeeId: identifierSchema,
    firstName: z.string().min(1),
    lastName: z.string().min(1),
    email: z.email(),
    department: z.string().min(1).optional(),
    startDate: z.string().min(1).optional(),
    managerId: identifierSchema.optional(),
  }),
});

type LearningEmployee = z.infer<typeof employeeEventSchema>['data'];

interface PreparedEmployee {
  employee: LearningEmployee;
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
    const { data: employee } = employeeEventSchema.parse(trigger.payload);
    if (!employee.managerId) {
      return { employee };
    }

    const managerLearningId = await context.appClient.resolveMapping(
      'entity-employee',
      employee.managerId,
      this.targetSystem,
    );
    if (managerLearningId === null) {
      throw new AppClientError(
        'resolveMapping',
        'MAPPING_NOT_FOUND',
        new Error(`No Learning mapping exists for manager ${employee.managerId}`),
      );
    }

    return {
      employee,
      managerLearningId: String(managerLearningId),
    };
  }

  public transform(
    _trigger: WebhookTrigger,
    prepared: PreparedEmployee,
    _context: WebhookAdapterContext,
  ): TransformedOperation {
    const { managerId: _managerId, ...employee } = prepared.employee;
    return {
      operation: 'createEmployee',
      payload: {
        ...employee,
        ...(prepared.managerLearningId
          ? { managerId: prepared.managerLearningId }
          : {}),
      },
      mappingIntent: {
        entityId: 'entity-employee',
        internalId: prepared.employee.employeeId,
        targetSystem: this.targetSystem,
      },
    };
  }
}
