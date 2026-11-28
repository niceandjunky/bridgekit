// SPDX-License-Identifier: Apache-2.0
import { AppClientError } from '../webhooks/app-client.js';
import {
  parseHrEmployeeInbound,
  toLearningEmployeeUpdatePayload,
  type CanonicalEmployee,
} from '../systems/contracts/person-employee.registry.js';
import type { ContractRegistry } from '../systems/contracts/types.js';
import type {
  TransformedOperation,
  WebhookAdapter,
  WebhookAdapterContext,
  WebhookTrigger,
} from './registry.js';

interface PreparedEmployeeUpdate {
  update: CanonicalEmployee;
  learningEmployeeId: string;
  managerLearningId?: string;
}

export class HrEmployeeUpdatedToLearningAdapter
  implements WebhookAdapter<PreparedEmployeeUpdate> {
  public readonly name = 'hr-employee-updated-to-learning';
  public readonly targetSystem = 'learning';

  public constructor(
    private readonly contractRegistry?: ContractRegistry,
  ) {}

  public async prepare(
    trigger: WebhookTrigger,
    context: WebhookAdapterContext,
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
        update.externalId,
      );
    if (canonicalEmployeeId === null) {
      throw new AppClientError(
        'resolveMapping',
        'MAPPING_NOT_FOUND',
        new Error(`No canonical mapping exists for employee ${update.externalId}`),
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
        new Error(`No Learning mapping exists for employee ${update.externalId}`),
      );
    }

    if (update.managerExternalId === undefined) {
      return {
        update,
        learningEmployeeId: String(learningEmployeeId),
      };
    }

    const managerCanonicalId = await context.appClient.resolveCanonicalIdentity(
      'entity-employee',
      'hr',
      update.managerExternalId,
    );
    if (managerCanonicalId === null) {
      throw new AppClientError(
        'resolveMapping',
        'MAPPING_NOT_FOUND',
        new Error(
          `No canonical mapping exists for manager ${update.managerExternalId}`,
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
          `No Learning mapping exists for manager ${update.managerExternalId}`,
        ),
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
    return {
      operation: 'updateEmployee',
      targetId: prepared.learningEmployeeId,
      payload: toLearningEmployeeUpdatePayload(
        prepared.update,
        prepared.managerLearningId,
      ),
    };
  }
}
