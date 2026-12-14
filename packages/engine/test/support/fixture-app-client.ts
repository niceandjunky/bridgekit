// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';
import {
  AppClientError,
  AppDatabaseClient as EngineAppDatabaseClient,
  MockAppClient as EngineMockAppClient,
  type AppMappingFixture,
} from '../../src/workflows/app-client.js';
import type { AppPersistence } from '../../src/persistence/database.js';
import {
  EntityPersistenceRegistry,
  mergeEntityPersistenceContributions,
  type EntityPersistenceContribution,
  type EntityRepository,
} from '../../src/contracts/entity-persistence.js';
import {
  fixtureEntityPersistence,
  type CanonicalProfile,
  type CanonicalIdentity,
  type ProfileProjection,
  type IdentityProjection,
} from './fixture-persistence.js';

export class FixtureAppDatabaseClient
  extends EngineAppDatabaseClient
{
  private readonly fixtureRepositories: EntityPersistenceRegistry;

  public constructor(
    database: AppPersistence,
    contribution: EntityPersistenceContribution = fixtureEntityPersistence,
  ) {
    const hostContribution = contribution === fixtureEntityPersistence
      ? contribution
      : mergeEntityPersistenceContributions(
        fixtureEntityPersistence,
        contribution,
      );
    super(database, hostContribution);
    this.fixtureRepositories = new EntityPersistenceRegistry(hostContribution);
    this.database = database;
  }

  private readonly database: AppPersistence;

  public async createIdentity(
    projection: IdentityProjection,
  ): Promise<CanonicalIdentity> {
    return this.run('createIdentity', () =>
      this.identityRepository.create(this.database, projection));
  }

  public async loadIdentity(id: string): Promise<CanonicalIdentity | null> {
    return this.run('loadIdentity', () =>
      this.identityRepository.load(this.database, id));
  }

  public async updateIdentityProjection(
    id: string,
    projection: IdentityProjection,
  ): Promise<void> {
    await this.run('updateIdentityProjection', () =>
      this.identityRepository.update(this.database, id, projection));
  }

  public async createProfile(
    projection: ProfileProjection,
  ): Promise<CanonicalProfile> {
    return this.run('createProfile', () =>
      this.profileRepository.create(this.database, projection));
  }

  public async loadProfile(id: string): Promise<CanonicalProfile | null> {
    return this.run('loadProfile', () =>
      this.profileRepository.load(this.database, id));
  }

  public async updateProfileProjection(
    id: string,
    projection: Partial<ProfileProjection>,
  ): Promise<void> {
    await this.run('updateProfileProjection', () =>
      this.profileRepository.update(this.database, id, projection));
  }

  public async softDeleteIdentity(id: string): Promise<void> {
    await this.run('softDeleteIdentity', () =>
      this.identityRepository.softDelete(this.database, id));
  }

  public async softDeleteProfile(id: string): Promise<void> {
    await this.run('softDeleteProfile', () =>
      this.profileRepository.softDelete(this.database, id));
  }

  private async run<T>(operation: string, action: () => T): Promise<T> {
    try {
      return action();
    } catch (error) {
      if (error instanceof AppClientError) throw error;
      const code = (error as { code?: unknown } | null)?.code;
      throw new AppClientError(
        operation,
        typeof code === 'string' && code.startsWith('SQLITE_CONSTRAINT')
          ? 'CONSTRAINT_VIOLATION'
          : 'DATABASE_UNAVAILABLE',
        error,
      );
    }
  }

  private get identityRepository(): EntityRepository<
    CanonicalIdentity,
    IdentityProjection
  > {
    return this.fixtureRepositories.getRepositoryForEntity('Identity');
  }

  private get profileRepository(): EntityRepository<
    CanonicalProfile,
    ProfileProjection,
    Partial<ProfileProjection>
  > {
    return this.fixtureRepositories.getRepositoryForEntity('Profile');
  }
}

export class FixtureMockAppClient extends EngineMockAppClient {
  private readonly identities = new Map<string, CanonicalIdentity>();
  private readonly profiles = new Map<string, CanonicalProfile>();

  public constructor(fixtures: readonly AppMappingFixture[] = []) {
    super(fixtures);
  }

  public async createIdentity(
    projection: IdentityProjection,
  ): Promise<CanonicalIdentity> {
    const now = new Date().toISOString();
    const identity: CanonicalIdentity = {
      id: randomUUID(),
      firstName: projection.firstName ?? null,
      lastName: projection.lastName ?? null,
      email: projection.email ?? null,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    };
    this.identities.set(identity.id, identity);
    return identity;
  }

  public async loadIdentity(id: string): Promise<CanonicalIdentity | null> {
    return this.identities.get(id) ?? null;
  }

  public async updateIdentityProjection(
    id: string,
    projection: IdentityProjection,
  ): Promise<void> {
    const identity = this.identities.get(id);
    if (identity === undefined) {
      throw new Error(`Active Identity ${id} was not found`);
    }
    this.identities.set(id, {
      ...identity,
      ...projection,
      updatedAt: new Date().toISOString(),
    });
  }

  public async createProfile(
    projection: ProfileProjection,
  ): Promise<CanonicalProfile> {
    if (!this.hasActiveIdentity(projection.identityId)) {
      throw new Error(`Active Identity ${projection.identityId} was not found`);
    }
    if (
      projection.managerProfileId !== undefined &&
      projection.managerProfileId !== null &&
      !this.hasActiveProfile(projection.managerProfileId)
    ) {
      throw new Error(
        `Active Profile ${projection.managerProfileId} was not found`,
      );
    }
    const now = new Date().toISOString();
    const profile: CanonicalProfile = {
      id: randomUUID(),
      recordKey: projection.recordKey?.trim().toLowerCase() ?? null,
      identityId: projection.identityId,
      managerProfileId: projection.managerProfileId ?? null,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    };
    this.profiles.set(profile.id, profile);
    return profile;
  }

  public async loadProfile(id: string): Promise<CanonicalProfile | null> {
    return this.profiles.get(id) ?? null;
  }

  public async updateProfileProjection(
    id: string,
    projection: Partial<ProfileProjection>,
  ): Promise<void> {
    const profile = this.profiles.get(id);
    if (profile === undefined || profile.deletedAt !== null) {
      throw new Error(`Active Profile ${id} was not found`);
    }
    if (
      projection.identityId !== undefined &&
      !this.hasActiveIdentity(projection.identityId)
    ) {
      throw new Error(`Active Identity ${projection.identityId} was not found`);
    }
    if (
      projection.managerProfileId !== undefined &&
      projection.managerProfileId !== null &&
      !this.hasActiveProfile(projection.managerProfileId)
    ) {
      throw new Error(
        `Active Profile ${projection.managerProfileId} was not found`,
      );
    }
    this.profiles.set(id, {
      ...profile,
      ...projection,
      ...(projection.recordKey === undefined
        ? {}
        : {
            recordKey: projection.recordKey?.trim().toLowerCase() ?? null,
          }),
      updatedAt: new Date().toISOString(),
    });
  }

  public async softDeleteIdentity(id: string): Promise<void> {
    const identity = this.identities.get(id);
    if (identity === undefined || identity.deletedAt !== null) {
      throw new Error(`Active Identity ${id} was not found`);
    }
    const hasRole = [...this.profiles.values()].some(
      (profile) => profile.identityId === id && profile.deletedAt === null,
    );
    if (hasRole || this.hasActiveMapping('entity-identity', id)) {
      throw new AppClientError(
        'softDeleteIdentity',
        'CONSTRAINT_VIOLATION',
        new Error(`Identity ${id} still has an active role or System Mapping`),
      );
    }
    this.identities.set(id, {
      ...identity,
      deletedAt: new Date().toISOString(),
    });
  }

  public async softDeleteProfile(id: string): Promise<void> {
    const profile = this.profiles.get(id);
    if (profile === undefined || profile.deletedAt !== null) {
      throw new Error(`Active Profile ${id} was not found`);
    }
    const hasRole = [...this.profiles.values()].some(
      (candidate) =>
        candidate.managerProfileId === id && candidate.deletedAt === null,
    );
    if (hasRole || this.hasActiveMapping('entity-profile', id)) {
      throw new AppClientError(
        'softDeleteProfile',
        'CONSTRAINT_VIOLATION',
        new Error(`Profile ${id} still has an active role or System Mapping`),
      );
    }
    this.profiles.set(id, {
      ...profile,
      deletedAt: new Date().toISOString(),
    });
  }

  private hasActiveIdentity(id: string): boolean {
    const identity = this.identities.get(id);
    return identity !== undefined && identity.deletedAt === null;
  }

  private hasActiveProfile(id: string): boolean {
    const profile = this.profiles.get(id);
    return profile !== undefined && profile.deletedAt === null;
  }
}
