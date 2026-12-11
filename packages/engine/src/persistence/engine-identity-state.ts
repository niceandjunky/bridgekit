// SPDX-License-Identifier: Apache-2.0
import type {
  AppPersistence,
  AsyncAppPersistence,
  AsyncAppPersistenceTransaction,
} from './app-persistence-contract.js';

export interface ResolveCanonicalIdentityInput {
  readonly entityId: string;
  readonly systemId: string;
  readonly externalId: string;
}

export interface ResolveTargetMappingInput {
  readonly entityId: string;
  readonly internalId: string;
  readonly targetSystemId: string;
}

export interface ReplaceMappingInput {
  readonly entityId: string;
  readonly internalId: string;
  readonly systemId: string;
  readonly externalId: string;
}

export interface ArchiveMappingInput {
  readonly entityId: string;
  readonly internalId: string;
  readonly systemId: string;
}

export interface ArchiveMappingByExternalIdInput {
  readonly entityId: string;
  readonly systemId: string;
  readonly externalId: string;
}

export type LoadMappedTargetStateInput = ResolveTargetMappingInput;

export interface RecordDeliveredProjectionInput {
  readonly entityId: string;
  readonly internalId: string;
  readonly targetSystemId: string;
  readonly projection: Readonly<Record<string, unknown>>;
}

export interface EngineMappedTargetState {
  readonly externalId: string;
  readonly deliveredProjection: Record<string, unknown> | undefined;
}

export interface SyncEngineIdentityState {
  resolveCanonicalIdentity(
    input: ResolveCanonicalIdentityInput,
  ): string | undefined;
  resolveTargetMapping(input: ResolveTargetMappingInput): string | undefined;
  loadMappedTargetState(
    input: LoadMappedTargetStateInput,
  ): EngineMappedTargetState | undefined;
  replaceMapping(input: ReplaceMappingInput): void;
  archiveMapping(input: ArchiveMappingInput): void;
  archiveMappingByExternalId(input: ArchiveMappingByExternalIdInput): void;
  recordDeliveredProjection(input: RecordDeliveredProjectionInput): void;
}

export interface AsyncEngineIdentityState {
  resolveCanonicalIdentity(
    input: ResolveCanonicalIdentityInput,
  ): Promise<string | undefined>;
  resolveTargetMapping(
    input: ResolveTargetMappingInput,
  ): Promise<string | undefined>;
  loadMappedTargetState(
    input: LoadMappedTargetStateInput,
  ): Promise<EngineMappedTargetState | undefined>;
  replaceMapping(input: ReplaceMappingInput): Promise<void>;
  archiveMapping(input: ArchiveMappingInput): Promise<void>;
  archiveMappingByExternalId(
    input: ArchiveMappingByExternalIdInput,
  ): Promise<void>;
  recordDeliveredProjection(
    input: RecordDeliveredProjectionInput,
  ): Promise<void>;
}

export type SyncEngineIdentityStateAdapter = SyncEngineIdentityState;

export type AsyncEngineIdentityStateAdapter = AsyncEngineIdentityState;

const ENGINE_IDENTITY_STATE_REGISTRATION = Symbol.for(
  '@niceandjunky/bridgekit/engine-identity-state-registration',
);

type EngineIdentityStateRegistration =
  | {
      readonly kind: 'sync';
      readonly adapter: SyncEngineIdentityStateAdapter;
    }
  | {
      readonly kind: 'async';
      readonly adapter: AsyncEngineIdentityStateAdapter;
    };

type EngineIdentityStateRegisteredHost = {
  [key: symbol]: EngineIdentityStateRegistration | undefined;
};

export function registerSyncEngineIdentityState(
  host: object,
  adapter: SyncEngineIdentityStateAdapter,
): SyncEngineIdentityState {
  registerEngineIdentityState(host, { kind: 'sync', adapter });
  return createSyncEngineIdentityState(adapter);
}

export function registerAsyncEngineIdentityState(
  host: object,
  adapter: AsyncEngineIdentityStateAdapter,
): AsyncEngineIdentityState {
  registerEngineIdentityState(host, { kind: 'async', adapter });
  return createAsyncEngineIdentityState(adapter);
}

export function getSyncEngineIdentityState(
  host: AppPersistence,
): SyncEngineIdentityState {
  const registration = getEngineIdentityStateRegistration(host);
  if (registration?.kind !== 'sync') {
    throw new Error('Synchronous Engine identity state is not registered');
  }
  return createSyncEngineIdentityState(registration.adapter);
}

export function getAsyncEngineIdentityState(
  host: AsyncAppPersistence | AsyncAppPersistenceTransaction,
): AsyncEngineIdentityState {
  const registration = getEngineIdentityStateRegistration(host);
  if (registration?.kind !== 'async') {
    throw new Error('Asynchronous Engine identity state is not registered');
  }
  return createAsyncEngineIdentityState(registration.adapter);
}

export function createSyncEngineIdentityState(
  adapter: SyncEngineIdentityStateAdapter,
): SyncEngineIdentityState {
  return {
    resolveCanonicalIdentity: (input) =>
      adapter.resolveCanonicalIdentity(input),
    resolveTargetMapping: (input) => adapter.resolveTargetMapping(input),
    loadMappedTargetState: (input) => adapter.loadMappedTargetState(input),
    replaceMapping: (input) => adapter.replaceMapping(input),
    archiveMapping: (input) => adapter.archiveMapping(input),
    archiveMappingByExternalId: (input) =>
      adapter.archiveMappingByExternalId(input),
    recordDeliveredProjection: (input) =>
      adapter.recordDeliveredProjection(input),
  };
}

export function createAsyncEngineIdentityState(
  adapter: AsyncEngineIdentityStateAdapter,
): AsyncEngineIdentityState {
  return {
    resolveCanonicalIdentity: (input) =>
      adapter.resolveCanonicalIdentity(input),
    resolveTargetMapping: (input) => adapter.resolveTargetMapping(input),
    loadMappedTargetState: (input) => adapter.loadMappedTargetState(input),
    replaceMapping: (input) => adapter.replaceMapping(input),
    archiveMapping: (input) => adapter.archiveMapping(input),
    archiveMappingByExternalId: (input) =>
      adapter.archiveMappingByExternalId(input),
    recordDeliveredProjection: (input) =>
      adapter.recordDeliveredProjection(input),
  };
}

function registerEngineIdentityState(
  host: object,
  registration: EngineIdentityStateRegistration,
): void {
  Object.defineProperty(host, ENGINE_IDENTITY_STATE_REGISTRATION, {
    configurable: true,
    value: registration,
  });
}

function getEngineIdentityStateRegistration(
  host: object,
): EngineIdentityStateRegistration | undefined {
  return (host as EngineIdentityStateRegisteredHost)[
    ENGINE_IDENTITY_STATE_REGISTRATION
  ];
}
