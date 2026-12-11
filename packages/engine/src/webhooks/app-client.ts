// SPDX-License-Identifier: Apache-2.0
import type {
  AppPersistence,
  AsyncAppPersistence,
  AsyncAppPersistenceTransaction,
} from '../persistence/app-persistence-contract.js';
import {
  emptyAsyncEntityPersistenceContribution,
  EntityPersistenceRegistry,
  type AsyncEntityPersistenceContribution,
} from '../contracts/entity-persistence.js';
import {
  AppClientError,
  type AppClientErrorReason,
  type AppIdentifier,
} from '../contracts/app-client.js';
import {
  getAsyncEngineIdentityState,
  getSyncEngineIdentityState,
  hasAsyncEngineIdentityState,
  hasSyncEngineIdentityState,
} from '../persistence/engine-identity-state.js';

export {
  AppClientError,
  isAppClientError,
  type AppClientErrorReason,
  type AppIdentifier,
} from '../contracts/app-client.js';

function toAppClientError(
  operation: AppClientError['operation'],
  error: unknown,
): AppClientError {
  const code = (error as { code?: unknown } | null)?.code;
  const reason: AppClientErrorReason =
    typeof code === 'string' && code.startsWith('SQLITE_CONSTRAINT')
      ? 'CONSTRAINT_VIOLATION'
      : 'DATABASE_UNAVAILABLE';
  return new AppClientError(operation, reason, error);
}

export interface AppMappingFixture {
  entity_id: AppIdentifier;
  internal_id: AppIdentifier;
  target_system: string;
  external_id: AppIdentifier;
}

export interface AppClient {
  resolveCanonicalIdentity(
    entity_id: AppIdentifier,
    system_id: string,
    external_id: AppIdentifier,
  ): Promise<AppIdentifier | null>;

  resolveMapping(
    entity_id: AppIdentifier,
    internal_id: AppIdentifier,
    target_system: string,
  ): Promise<AppIdentifier | null>;

  replaceMapping(
    entity_id: AppIdentifier,
    internal_id: AppIdentifier,
    target_system: string,
    external_id: AppIdentifier,
  ): Promise<void>;
  persistDeliveredProjection?(
    entity_id: AppIdentifier,
    internal_id: AppIdentifier,
    target_system: string,
    projection: Readonly<Record<string, unknown>>,
  ): Promise<void>;
  persistDeliveryState?(
    operation: string,
    intent: {
      entityId: AppIdentifier;
      internalId: AppIdentifier;
      targetSystem: string;
      sourceSystem?: string;
      sourceExternalId?: string;
    },
    externalId: AppIdentifier,
    projection: Readonly<Record<string, unknown>> | undefined,
  ): Promise<void>;
  archiveMapping(
    entity_id: AppIdentifier,
    internal_id: AppIdentifier,
    target_system: string,
  ): Promise<void>;
  archiveMappingByExternalId(
    entity_id: AppIdentifier,
    target_system: string,
    external_id: AppIdentifier,
  ): Promise<void>;
}

function mappingKey(
  entityId: AppIdentifier,
  internalId: AppIdentifier,
  targetSystem: string,
): string {
  return JSON.stringify([String(entityId), String(internalId), targetSystem]);
}

export class AppDatabaseClient implements AppClient {
  private readonly entityPersistence: EntityPersistenceRegistry;

  public constructor(
    private readonly database: AppPersistence | AsyncAppPersistence,
    contribution: AsyncEntityPersistenceContribution =
      emptyAsyncEntityPersistenceContribution,
  ) {
    this.entityPersistence = new EntityPersistenceRegistry(contribution);
  }

  public async resolveCanonicalIdentity(
    entity_id: AppIdentifier,
    system_id: string,
    external_id: AppIdentifier,
  ): Promise<AppIdentifier | null> {
    try {
      return await identityState(this.database).resolveCanonicalIdentity({
        entityId: String(entity_id),
        systemId: this.entityPersistence.mappingSystemId(system_id),
        externalId: String(external_id),
      }) ?? null;
    } catch (error) {
      throw toAppClientError('resolveCanonicalIdentity', error);
    }
  }

  public async resolveMapping(
    entity_id: AppIdentifier,
    internal_id: AppIdentifier,
    target_system: string,
  ): Promise<AppIdentifier | null> {
    try {
      return await identityState(this.database).resolveTargetMapping({
        entityId: String(entity_id),
        internalId: String(internal_id),
        targetSystemId: this.entityPersistence.mappingSystemId(
          target_system,
        ),
      }) ?? null;
    } catch (error) {
      throw toAppClientError('resolveMapping', error);
    }
  }

  public async replaceMapping(
    entity_id: AppIdentifier,
    internal_id: AppIdentifier,
    target_system: string,
    external_id: AppIdentifier,
  ): Promise<void> {
    try {
      await identityState(this.database).replaceMapping({
        entityId: String(entity_id),
        internalId: String(internal_id),
        systemId: this.entityPersistence.mappingSystemId(target_system),
        externalId: String(external_id),
      });
    } catch (error) {
      throw toAppClientError('replaceMapping', error);
    }
  }

  public async archiveMapping(
    entity_id: AppIdentifier,
    internal_id: AppIdentifier,
    target_system: string,
  ): Promise<void> {
    try {
      await identityState(this.database).archiveMapping({
        entityId: String(entity_id),
        internalId: String(internal_id),
        systemId: this.entityPersistence.mappingSystemId(target_system),
      });
    } catch (error) {
      throw toAppClientError('archiveMapping', error);
    }
  }

  public async persistDeliveredProjection(
    entity_id: AppIdentifier,
    internal_id: AppIdentifier,
    target_system: string,
    projection: Readonly<Record<string, unknown>>,
  ): Promise<void> {
    try {
      await identityState(this.database).recordDeliveredProjection({
        entityId: String(entity_id),
        internalId: String(internal_id),
        targetSystemId: this.entityPersistence.mappingSystemId(target_system),
        projection,
      });
    } catch (error) {
      throw toAppClientError('replaceMapping', error);
    }
  }

  public async persistDeliveryState(
    operation: string,
    intent: {
      entityId: AppIdentifier;
      internalId: AppIdentifier;
      targetSystem: string;
      sourceSystem?: string;
      sourceExternalId?: string;
    },
    externalId: AppIdentifier,
    projection: Readonly<Record<string, unknown>> | undefined,
  ): Promise<void> {
    try {
      if (await this.entityPersistence.persistDeliveryState(this.database, {
        operation,
        entityId: String(intent.entityId),
        internalId: String(intent.internalId),
        targetSystem: this.entityPersistence.mappingSystemId(
          intent.targetSystem,
        ),
        externalId: String(externalId),
        ...(intent.sourceSystem === undefined
          ? {}
          : {
              sourceSystem: this.entityPersistence.mappingSystemId(
                intent.sourceSystem,
              ),
            }),
        ...(intent.sourceExternalId === undefined
          ? {}
          : { sourceExternalId: String(intent.sourceExternalId) }),
        ...(projection === undefined ? {} : { projection }),
      })) {
        return;
      }
      const transaction = this.database.transaction as (
        operation: (
          transaction?: AsyncAppPersistenceTransaction,
        ) => void | Promise<void>,
      ) => (() => void) | Promise<void>;
      const sourceSystem = intent.sourceSystem;
      const sourceExternalId = intent.sourceExternalId;
      const persistenceOperations = (
        persistence: AppPersistence | AsyncAppPersistenceTransaction,
      ): Array<() => void | Promise<void>> => [
        () => identityState(persistence).replaceMapping({
          entityId: String(intent.entityId),
          internalId: String(intent.internalId),
          systemId: this.entityPersistence.mappingSystemId(
            intent.targetSystem,
          ),
          externalId: String(externalId),
        }),
        ...(sourceSystem === undefined ||
          sourceExternalId === undefined
          ? []
          : [
              () => identityState(persistence).replaceMapping({
                entityId: String(intent.entityId),
                internalId: String(intent.internalId),
                systemId: this.entityPersistence.mappingSystemId(
                  sourceSystem,
                ),
                externalId: String(sourceExternalId),
              }),
            ]),
        ...(projection === undefined
          ? []
          : [
              () => identityState(persistence).recordDeliveredProjection({
                entityId: String(intent.entityId),
                internalId: String(intent.internalId),
                targetSystemId: this.entityPersistence.mappingSystemId(
                  intent.targetSystem,
                ),
                projection,
              }),
            ]),
      ];
      const pending = transaction.call(
        this.database,
        (transactionPersistence) => {
          if (transactionPersistence === undefined) {
            for (const operation of persistenceOperations(this.database)) {
              operation();
            }
            return;
          }
          return (async () => {
            for (const operation of persistenceOperations(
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
    } catch (error) {
      throw toAppClientError('persistDeliveryState', error);
    }
  }

  public async archiveMappingByExternalId(
    entity_id: AppIdentifier,
    target_system: string,
    external_id: AppIdentifier,
  ): Promise<void> {
    try {
      await identityState(this.database).archiveMappingByExternalId({
        entityId: String(entity_id),
        systemId: this.entityPersistence.mappingSystemId(target_system),
        externalId: String(external_id),
      });
    } catch (error) {
      throw toAppClientError('archiveMappingByExternalId', error);
    }
  }

}

function identityState(
  persistence:
    | AppPersistence
    | AsyncAppPersistence
    | AsyncAppPersistenceTransaction,
) {
  if ('prepare' in persistence && hasSyncEngineIdentityState(persistence)) {
    return getSyncEngineIdentityState(persistence);
  }
  if (!('prepare' in persistence) &&
    hasAsyncEngineIdentityState(persistence)) {
    return getAsyncEngineIdentityState(persistence);
  }
  return {
    resolveCanonicalIdentity: (input: {
      entityId: string;
      systemId: string;
      externalId: string;
    }) => persistence.resolveCanonicalIdentity(
      input.entityId,
      input.systemId,
      input.externalId,
    ),
    resolveTargetMapping: (input: {
      entityId: string;
      internalId: string;
      targetSystemId: string;
    }) => persistence.resolveMapping(
      input.entityId,
      input.internalId,
      input.targetSystemId,
    ),
    replaceMapping: (input: {
      entityId: string;
      internalId: string;
      systemId: string;
      externalId: string;
    }) => persistence.replaceMapping(
      input.entityId,
      input.internalId,
      input.systemId,
      input.externalId,
    ),
    archiveMapping: (input: {
      entityId: string;
      internalId: string;
      systemId: string;
    }) => persistence.archiveMapping(
      input.entityId,
      input.internalId,
      input.systemId,
    ),
    archiveMappingByExternalId: (input: {
      entityId: string;
      systemId: string;
      externalId: string;
    }) => persistence.archiveMappingByExternalId(
      input.entityId,
      input.systemId,
      input.externalId,
    ),
    recordDeliveredProjection: (input: {
      entityId: string;
      internalId: string;
      targetSystemId: string;
      projection: Readonly<Record<string, unknown>>;
    }) => persistence.updateDeliveredProjection(
      input.entityId,
      input.internalId,
      input.targetSystemId,
      input.projection,
    ),
  };
}

export class MockAppClient implements AppClient {
  private readonly mappings = new Map<string, AppIdentifier>();
  private readonly archivedMappings = new Map<string, AppIdentifier[]>();

  public constructor(fixtures: readonly AppMappingFixture[] = []) {
    for (const fixture of fixtures) {
      this.setMapping(fixture);
    }
  }

  public async resolveCanonicalIdentity(
    entity_id: AppIdentifier,
    system_id: string,
    external_id: AppIdentifier,
  ): Promise<AppIdentifier | null> {
    for (const [key, mappedExternalId] of this.mappings.entries()) {
      const [mappedEntityId, internalId, mappedSystem] = JSON.parse(
        key,
      ) as string[];
      if (
        mappedEntityId === String(entity_id) &&
        mappedSystem === system_id &&
        String(mappedExternalId) === String(external_id)
      ) {
        return internalId;
      }
    }
    return null;
  }

  public async resolveMapping(
    entity_id: AppIdentifier,
    internal_id: AppIdentifier,
    target_system: string,
  ): Promise<AppIdentifier | null> {
    const direct = this.mappings.get(
      mappingKey(entity_id, internal_id, target_system),
    );
    if (direct !== undefined) {
      return direct;
    }
    for (const [key, externalId] of this.mappings.entries()) {
      const [mappedEntityId, canonicalId] = JSON.parse(key) as string[];
      if (
        mappedEntityId === String(entity_id) &&
        String(externalId) === String(internal_id)
      ) {
        return this.mappings.get(
          mappingKey(entity_id, canonicalId, target_system),
        ) ?? null;
      }
    }
    return null;
  }

  public async replaceMapping(
    entity_id: AppIdentifier,
    internal_id: AppIdentifier,
    target_system: string,
    external_id: AppIdentifier,
  ): Promise<void> {
    this.setMapping({
      entity_id,
      internal_id,
      target_system,
      external_id,
    });
  }


  public async archiveMapping(
    entity_id: AppIdentifier,
    internal_id: AppIdentifier,
    target_system: string,
  ): Promise<void> {
    const key = mappingKey(entity_id, internal_id, target_system);
    const externalId = this.mappings.get(key);
    if (externalId !== undefined) {
      this.archiveMappingValue(key, externalId);
    }
  }

  public async archiveMappingByExternalId(
    entity_id: AppIdentifier,
    target_system: string,
    external_id: AppIdentifier,
  ): Promise<void> {
    for (const [key, mappedExternalId] of this.mappings.entries()) {
      const [mappedEntityId, , mappedSystem] = JSON.parse(key) as string[];
      if (
        mappedEntityId === String(entity_id)
        && mappedSystem === target_system
        && String(mappedExternalId) === String(external_id)
      ) {
        this.archiveMappingValue(key, mappedExternalId);
      }
    }
  }

  private setMapping(fixture: AppMappingFixture): void {
    const key = mappingKey(
      fixture.entity_id,
      fixture.internal_id,
      fixture.target_system,
    );
    const activeExternalId = this.mappings.get(key);
    if (
      activeExternalId !== undefined
      && String(activeExternalId) !== String(fixture.external_id)
    ) {
      this.archiveMappingValue(key, activeExternalId);
    }
    for (const [otherKey, otherExternalId] of [...this.mappings.entries()]) {
      const [otherEntityId, , otherSystem] = JSON.parse(otherKey) as string[];
      if (
        otherKey !== key &&
        otherEntityId === String(fixture.entity_id) &&
        otherSystem === fixture.target_system &&
        String(otherExternalId) === String(fixture.external_id)
      ) {
        this.archiveMappingValue(otherKey, otherExternalId);
      }
    }
    this.mappings.set(key, fixture.external_id);
  }

  protected hasActiveMapping(entityId: string, internalId: string): boolean {
    return [...this.mappings.keys()].some((key) => {
      const [mappedEntityId, mappedInternalId] = JSON.parse(key) as string[];
      return mappedEntityId === entityId && mappedInternalId === internalId;
    });
  }

  private archiveMappingValue(
    key: string,
    externalId: AppIdentifier,
  ): void {
    const archived = this.archivedMappings.get(key) ?? [];
    archived.push(externalId);
    this.archivedMappings.set(key, archived);
    this.mappings.delete(key);
  }
}
