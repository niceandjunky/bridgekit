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

const employeeUpdateEventSchema = z.object({
  data: z.object({
    employeeId: identifierSchema,
    firstName: z.string().min(1).optional(),
    lastName: z.string().min(1).optional(),
    email: z.email().optional(),
    department: z.string().min(1).optional(),
    startDate: z.string().min(1).optional(),
    managerId: identifierSchema.optional(),
  }).refine(
    ({ employeeId: _employeeId, ...updates }) => Object.values(updates).some(
      (value) => value !== undefined,
    ),
    { message: 'Employee update must include at least one changed field' },
  ),
});

type EmployeeUpdate = z.infer<typeof employeeUpdateEventSchema>['data'];

interface PreparedEmployeeUpdate {
  update: EmployeeUpdate;
  learningEmployeeId: string;
  managerLearningId?: string;
}

export class HrEmployeeUpdatedToLearningAdapter
  implements WebhookAdapter<PreparedEmployeeUpdate> {
  public readonly name = 'hr-employee-updated-to-learning';
  public readonly targetSystem = 'learning';

  public async prepare(
    trigger: WebhookTrigger,
    context: WebhookAdapterContext,
  ): Promise<PreparedEmployeeUpdate> {
    const { data: update } = employeeUpdateEventSchema.parse(trigger.payload);
    const learningEmployeeId = await context.appClient.resolveMapping(
      'entity-employee',
      update.employeeId,
      this.targetSystem,
    );
    if (learningEmployeeId === null) {
      throw new AppClientError(
        'resolveMapping',
        'MAPPING_NOT_FOUND',
        new Error(`No Learning mapping exists for employee ${update.employeeId}`),
      );
    }

    if (update.managerId === undefined) {
      return {
        update,
        learningEmployeeId: String(learningEmployeeId),
      };
    }

    const managerLearningId = await context.appClient.resolveMapping(
      'entity-employee',
      update.managerId,
      this.targetSystem,
    );
    if (managerLearningId === null) {
      throw new AppClientError(
        'resolveMapping',
        'MAPPING_NOT_FOUND',
        new Error(`No Learning mapping exists for manager ${update.managerId}`),
      );
    }

    return {
      update,
      learningEmployeeId: String(learningEmployeeId),
      managerLearningId: String(managerLearningId),
    };
  }

  public transform(
    _trigger: WebhookTrigger,
    prepared: PreparedEmployeeUpdate,
    _context: WebhookAdapterContext,
  ): TransformedOperation {
    const { employeeId: _employeeId, managerId: _managerId, ...changes } = prepared.update;
    return {
      operation: 'updateEmployee',
      targetId: prepared.learningEmployeeId,
      payload: {
        ...changes,
        ...(prepared.managerLearningId !== undefined
          ? { managerId: prepared.managerLearningId }
          : {}),
      },
    };
  }
}
