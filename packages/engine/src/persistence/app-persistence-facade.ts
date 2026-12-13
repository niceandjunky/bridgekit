// SPDX-License-Identifier: Apache-2.0
import {
  emptyAsyncEntityPersistenceContribution,
  EntityPersistenceRegistry,
  type AsyncEntityPersistenceContribution,
} from '../contracts/entity-persistence.js';
import type {
  AppPersistence,
  AsyncAppPersistence,
  AsyncAppPersistenceTransaction,
} from './app-persistence-contract.js';
import { getEngineIdentityState } from './engine-identity-state.js';

export interface ResolveCanonicalIdentityCommand {
  readonly entityId: string;
  readonly system: string;
  readonly externalId: string;
}

export interface ResolveTargetMappingCommand {
  readonly entityId: string;
  readonly internalId: string;
  readonly targetSystem: string;
}

export interface ReplaceAppMappingCommand {
  readonly entityId: string;
  readonly internalId: string;
  readonly system: string;
  readonly externalId: string;
}

export interface ArchiveAppMappingCommand {
  readonly entityId: string;
  readonly internalId: string;
  readonly system: string;
}

export interface ArchiveAppMappingByExternalIdCommand {
  readonly entityId: string;
  readonly system: string;
  readonly externalId: string;
}

export interface RecordDeliveredProjectionCommand {
  readonly entityId: string;
  readonly internalId: string;
  readonly targetSystem: string;
  readonly projection: Readonly<Record<string, unknown>>;
}

export interface PersistDeliveryStateCommand {
  readonly operation: string;
  readonly entityId: string;
  readonly internalId: string;
  readonly targetSystem: string;
  readonly externalId: string;
  readonly sourceSystem?: string;
  readonly sourceExternalId?: string;
  readonly projection?: Readonly<Record<string, unknown>>;
}

export interface AppPersistenceFacade {
  resolveCanonicalIdentity(
    command: ResolveCanonicalIdentityCommand,
  ): Promise<string | undefined>;
  resolveTargetMapping(
    command: ResolveTargetMappingCommand,
  ): Promise<string | undefined>;
  replaceMapping(command: ReplaceAppMappingCommand): Promise<void>;
  archiveMapping(command: ArchiveAppMappingCommand): Promise<void>;
  archiveMappingByExternalId(
    command: ArchiveAppMappingByExternalIdCommand,
  ): Promise<void>;
  recordDeliveredProjection(
    command: RecordDeliveredProjectionCommand,
  ): Promise<void>;
  persistDeliveryState(command: PersistDeliveryStateCommand): Promise<void>;
}

export function createAppPersistenceFacade(
  database: AppPersistence | AsyncAppPersistence,
  contribution: AsyncEntityPersistenceContribution =
    emptyAsyncEntityPersistenceContribution,
): AppPersistenceFacade {
  return new DefaultAppPersistenceFacade(database, contribution);
}

class DefaultAppPersistenceFacade implements AppPersistenceFacade {
  private readonly entityPersistence: EntityPersistenceRegistry;

  public constructor(
    private readonly database: AppPersistence | AsyncAppPersistence,
    contribution: AsyncEntityPersistenceContribution,
  ) {
    this.entityPersistence = new EntityPersistenceRegistry(contribution);
  }

  public async resolveCanonicalIdentity(
    command: ResolveCanonicalIdentityCommand,
  ): Promise<string | undefined> {
    return await identityState(this.database).resolveCanonicalIdentity({
      entityId: command.entityId,
      systemId: this.entityPersistence.mappingSystemId(command.system),
      externalId: command.externalId,
    });
  }

  public async resolveTargetMapping(
    command: ResolveTargetMappingCommand,
  ): Promise<string | undefined> {
    return await identityState(this.database).resolveTargetMapping({
      entityId: command.entityId,
      internalId: command.internalId,
      targetSystemId: this.entityPersistence.mappingSystemId(
        command.targetSystem,
      ),
    });
  }

  public async replaceMapping(
    command: ReplaceAppMappingCommand,
  ): Promise<void> {
    await identityState(this.database).replaceMapping({
      entityId: command.entityId,
      internalId: command.internalId,
      systemId: this.entityPersistence.mappingSystemId(command.system),
      externalId: command.externalId,
    });
  }

  public async archiveMapping(
    command: ArchiveAppMappingCommand,
  ): Promise<void> {
    await identityState(this.database).archiveMapping({
      entityId: command.entityId,
      internalId: command.internalId,
      systemId: this.entityPersistence.mappingSystemId(command.system),
    });
  }

  public async archiveMappingByExternalId(
    command: ArchiveAppMappingByExternalIdCommand,
  ): Promise<void> {
    await identityState(this.database).archiveMappingByExternalId({
      entityId: command.entityId,
      systemId: this.entityPersistence.mappingSystemId(command.system),
      externalId: command.externalId,
    });
  }

  public async recordDeliveredProjection(
    command: RecordDeliveredProjectionCommand,
  ): Promise<void> {
    await identityState(this.database).recordDeliveredProjection({
      entityId: command.entityId,
      internalId: command.internalId,
      targetSystemId: this.entityPersistence.mappingSystemId(
        command.targetSystem,
      ),
      projection: command.projection,
    });
  }

  public async persistDeliveryState(
    command: PersistDeliveryStateCommand,
  ): Promise<void> {
    if (await this.entityPersistence.persistDeliveryState(this.database, {
      operation: command.operation,
      entityId: command.entityId,
      internalId: command.internalId,
      targetSystem: this.entityPersistence.mappingSystemId(
        command.targetSystem,
      ),
      externalId: command.externalId,
      ...(command.sourceSystem === undefined
        ? {}
        : {
            sourceSystem: this.entityPersistence.mappingSystemId(
              command.sourceSystem,
            ),
          }),
      ...(command.sourceExternalId === undefined
        ? {}
        : { sourceExternalId: command.sourceExternalId }),
      ...(command.projection === undefined
        ? {}
        : { projection: command.projection }),
    })) {
      return;
    }

    const transaction = this.database.transaction as (
      operation: (
        transaction?: AsyncAppPersistenceTransaction,
      ) => void | Promise<void>,
    ) => (() => void) | Promise<void>;
    const pending = transaction.call(
      this.database,
      (transactionPersistence) => {
        if (transactionPersistence === undefined) {
          for (const operation of this.persistenceOperations(
            command,
            this.database,
          )) {
            operation();
          }
          return;
        }
        return (async () => {
          for (const operation of this.persistenceOperations(
            command,
            transactionPersistence,
          )) {
            await operation();
          }
        })();
      },
    );
    if (typeof pending === 'function') {
      await pending();
    } else {
      await pending;
    }
  }

  private persistenceOperations(
    command: PersistDeliveryStateCommand,
    persistence: AppPersistence | AsyncAppPersistenceTransaction,
  ): Array<() => void | Promise<void>> {
    return [
      () => identityState(persistence).replaceMapping({
        entityId: command.entityId,
        internalId: command.internalId,
        systemId: this.entityPersistence.mappingSystemId(
          command.targetSystem,
        ),
        externalId: command.externalId,
      }),
      ...(command.sourceSystem === undefined ||
        command.sourceExternalId === undefined
        ? []
        : [
            () => identityState(persistence).replaceMapping({
              entityId: command.entityId,
              internalId: command.internalId,
              systemId: this.entityPersistence.mappingSystemId(
                command.sourceSystem,
              ),
              externalId: command.sourceExternalId,
            }),
          ]),
      ...(command.projection === undefined
        ? []
        : [
            () => identityState(persistence).recordDeliveredProjection({
              entityId: command.entityId,
              internalId: command.internalId,
              targetSystemId: this.entityPersistence.mappingSystemId(
                command.targetSystem,
              ),
              projection: command.projection,
            }),
          ]),
    ];
  }
}

function identityState(
  persistence:
    | AppPersistence
    | AsyncAppPersistence
    | AsyncAppPersistenceTransaction,
) {
  return getEngineIdentityState(persistence);
}
