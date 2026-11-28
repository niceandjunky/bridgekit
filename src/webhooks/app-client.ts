// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'crypto';
import type {
  AppPersistence,
  CanonicalEmployee,
  CanonicalPerson,
  EmployeeProjection,
  PersonProjection,
} from '../db/database.js';
import {
  EntityPersistenceRegistry,
  type EntityPersistenceContribution,
} from '../engine/contracts/entity-persistence.js';
import {
  personEmployeeEntityPersistence,
} from '../systems/app/entity-persistence.js';

export type AppIdentifier = string | number;

export type AppClientErrorReason =
  | 'MAPPING_NOT_FOUND'
  | 'DATABASE_UNAVAILABLE'
  | 'CONSTRAINT_VIOLATION';

export class AppClientError extends Error {
  public readonly cause: unknown;

  public constructor(
    public readonly operation:
      | 'resolveCanonicalIdentity'
      | 'resolveMapping'
      | 'replaceMapping'
      | 'archiveMapping'
      | 'archiveMappingByExternalId'
      | 'createPerson'
      | 'loadPerson'
      | 'updatePersonProjection'
      | 'createEmployee'
      | 'loadEmployee'
      | 'updateEmployeeProjection'
      | 'softDeletePerson'
      | 'softDeleteEmployee',
    public readonly reason: AppClientErrorReason,
    cause: unknown,
  ) {
    super(
      `AppClient ${operation} failed (${reason}): ${cause instanceof Error ? cause.message : String(cause)}`,
    );
    this.name = 'AppClientError';
    this.cause = cause;
  }
}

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
  createPerson(projection: PersonProjection): Promise<CanonicalPerson>;
  loadPerson(id: string): Promise<CanonicalPerson | null>;
  updatePersonProjection(
    id: string,
    projection: PersonProjection,
  ): Promise<void>;
  createEmployee(projection: EmployeeProjection): Promise<CanonicalEmployee>;
  loadEmployee(id: string): Promise<CanonicalEmployee | null>;
  updateEmployeeProjection(
    id: string,
    projection: Partial<EmployeeProjection>,
  ): Promise<void>;
  softDeletePerson(id: string): Promise<void>;
  softDeleteEmployee(id: string): Promise<void>;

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

interface PersonRepository {
  create(
    database: unknown,
    projection: PersonProjection,
  ): CanonicalPerson;
  load(database: unknown, id: string): CanonicalPerson | null;
  update(
    database: unknown,
    id: string,
    projection: PersonProjection,
  ): void;
  softDelete(database: unknown, id: string): void;
}

interface EmployeeRepository {
  create(
    database: unknown,
    projection: EmployeeProjection,
  ): CanonicalEmployee;
  load(database: unknown, id: string): CanonicalEmployee | null;
  update(
    database: unknown,
    id: string,
    projection: Partial<EmployeeProjection>,
  ): void;
  softDelete(database: unknown, id: string): void;
}

function mappingKey(
  entityId: AppIdentifier,
  internalId: AppIdentifier,
  targetSystem: string,
): string {
  return JSON.stringify([String(entityId), String(internalId), targetSystem]);
}

function toMappingSystemId(systemId: string): string {
  return systemId === 'hr' ? 'system-hr' : systemId;
}

export class AppDatabaseClient implements AppClient {
  private readonly entityPersistence: EntityPersistenceRegistry;

  public constructor(
    private readonly database: AppPersistence,
    contribution: EntityPersistenceContribution =
      personEmployeeEntityPersistence,
  ) {
    this.entityPersistence = new EntityPersistenceRegistry(contribution);
  }

  public async createPerson(
    projection: PersonProjection,
  ): Promise<CanonicalPerson> {
    try {
      return this.personRepository.create(this.database, projection);
    } catch (error) {
      throw toAppClientError('createPerson', error);
    }
  }

  public async loadPerson(id: string): Promise<CanonicalPerson | null> {
    try {
      return this.personRepository.load(this.database, String(id));
    } catch (error) {
      throw toAppClientError('loadPerson', error);
    }
  }

  public async updatePersonProjection(
    id: string,
    projection: PersonProjection,
  ): Promise<void> {
    try {
      this.personRepository.update(this.database, id, projection);
    } catch (error) {
      throw toAppClientError('updatePersonProjection', error);
    }
  }

  public async createEmployee(
    projection: EmployeeProjection,
  ): Promise<CanonicalEmployee> {
    try {
      return this.employeeRepository.create(this.database, projection);
    } catch (error) {
      throw toAppClientError('createEmployee', error);
    }
  }

  public async loadEmployee(id: string): Promise<CanonicalEmployee | null> {
    try {
      return this.employeeRepository.load(this.database, String(id));
    } catch (error) {
      throw toAppClientError('loadEmployee', error);
    }
  }

  public async updateEmployeeProjection(
    id: string,
    projection: Partial<EmployeeProjection>,
  ): Promise<void> {
    try {
      this.employeeRepository.update(this.database, id, projection);
    } catch (error) {
      throw toAppClientError('updateEmployeeProjection', error);
    }
  }

  public async softDeletePerson(id: string): Promise<void> {
    try {
      this.personRepository.softDelete(this.database, id);
    } catch (error) {
      throw toAppClientError('softDeletePerson', error);
    }
  }

  public async softDeleteEmployee(id: string): Promise<void> {
    try {
      this.employeeRepository.softDelete(this.database, id);
    } catch (error) {
      throw toAppClientError('softDeleteEmployee', error);
    }
  }

  public async resolveCanonicalIdentity(
    entity_id: AppIdentifier,
    system_id: string,
    external_id: AppIdentifier,
  ): Promise<AppIdentifier | null> {
    try {
      return this.database.resolveCanonicalIdentity(
        String(entity_id),
        system_id,
        String(external_id),
      ) ?? null;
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
      return this.database.resolveMapping(
        String(entity_id),
        String(internal_id),
        target_system,
      ) ?? null;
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
      this.database.replaceMapping(
        String(entity_id),
        String(internal_id),
        toMappingSystemId(target_system),
        String(external_id),
      );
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
      this.database.archiveMapping(
        String(entity_id),
        String(internal_id),
        toMappingSystemId(target_system),
      );
    } catch (error) {
      throw toAppClientError('archiveMapping', error);
    }
  }

  public async archiveMappingByExternalId(
    entity_id: AppIdentifier,
    target_system: string,
    external_id: AppIdentifier,
  ): Promise<void> {
    try {
      this.database.archiveMappingByExternalId(
        String(entity_id),
        toMappingSystemId(target_system),
        String(external_id),
      );
    } catch (error) {
      throw toAppClientError('archiveMappingByExternalId', error);
    }
  }

  private get personRepository(): PersonRepository {
    return this.entityPersistence.getRepository<PersonRepository>(
      'PersonRepository',
    );
  }

  private get employeeRepository(): EmployeeRepository {
    return this.entityPersistence.getRepository<EmployeeRepository>(
      'EmployeeRepository',
    );
  }
}

export class MockAppClient implements AppClient {
  private readonly mappings = new Map<string, AppIdentifier>();
  private readonly archivedMappings = new Map<string, AppIdentifier[]>();
  private readonly people = new Map<string, CanonicalPerson>();
  private readonly employees = new Map<string, CanonicalEmployee>();

  public constructor(fixtures: readonly AppMappingFixture[] = []) {
    for (const fixture of fixtures) {
      this.setMapping(fixture);
    }
  }

  public async createPerson(
    projection: PersonProjection,
  ): Promise<CanonicalPerson> {
    const now = new Date().toISOString();
    const person: CanonicalPerson = {
      id: randomUUID(),
      firstName: projection.firstName ?? null,
      lastName: projection.lastName ?? null,
      email: projection.email ?? null,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    };
    this.people.set(person.id, person);
    return person;
  }

  public async loadPerson(id: string): Promise<CanonicalPerson | null> {
    return this.people.get(id) ?? null;
  }

  public async updatePersonProjection(
    id: string,
    projection: PersonProjection,
  ): Promise<void> {
    const person = this.people.get(id);
    if (person === undefined) {
      throw new Error(`Active Person ${id} was not found`);
    }
    this.people.set(id, {
      ...person,
      ...projection,
      updatedAt: new Date().toISOString(),
    });
  }

  public async createEmployee(
    projection: EmployeeProjection,
  ): Promise<CanonicalEmployee> {
    if (!this.hasActivePerson(projection.personId)) {
      throw new Error(`Active Person ${projection.personId} was not found`);
    }
    if (
      projection.managerEmployeeId !== undefined &&
      projection.managerEmployeeId !== null &&
      !this.hasActiveEmployee(projection.managerEmployeeId)
    ) {
      throw new Error(
        `Active Employee ${projection.managerEmployeeId} was not found`,
      );
    }
    const now = new Date().toISOString();
    const employee: CanonicalEmployee = {
      id: randomUUID(),
      personId: projection.personId,
      managerEmployeeId: projection.managerEmployeeId ?? null,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    };
    this.employees.set(employee.id, employee);
    return employee;
  }

  public async loadEmployee(id: string): Promise<CanonicalEmployee | null> {
    return this.employees.get(id) ?? null;
  }

  public async updateEmployeeProjection(
    id: string,
    projection: Partial<EmployeeProjection>,
  ): Promise<void> {
    const employee = this.employees.get(id);
    if (employee === undefined || employee.deletedAt !== null) {
      throw new Error(`Active Employee ${id} was not found`);
    }
    if (
      projection.personId !== undefined &&
      !this.hasActivePerson(projection.personId)
    ) {
      throw new Error(`Active Person ${projection.personId} was not found`);
    }
    if (
      projection.managerEmployeeId !== undefined &&
      projection.managerEmployeeId !== null &&
      !this.hasActiveEmployee(projection.managerEmployeeId)
    ) {
      throw new Error(
        `Active Employee ${projection.managerEmployeeId} was not found`,
      );
    }
    this.employees.set(id, {
      ...employee,
      ...projection,
      updatedAt: new Date().toISOString(),
    });
  }

  public async softDeletePerson(id: string): Promise<void> {
    const person = this.people.get(id);
    if (person === undefined || person.deletedAt !== null) {
      throw new Error(`Active Person ${id} was not found`);
    }
    const hasRole = [...this.employees.values()].some(
      (employee) => employee.personId === id && employee.deletedAt === null,
    );
    if (hasRole || this.hasActiveMapping('entity-person', id)) {
      throw new AppClientError(
        'softDeletePerson',
        'CONSTRAINT_VIOLATION',
        new Error(`Person ${id} still has an active role or System Mapping`),
      );
    }
    this.people.set(id, {
      ...person,
      deletedAt: new Date().toISOString(),
    });
  }

  public async softDeleteEmployee(id: string): Promise<void> {
    const employee = this.employees.get(id);
    if (employee === undefined || employee.deletedAt !== null) {
      throw new Error(`Active Employee ${id} was not found`);
    }
    const hasRole = [...this.employees.values()].some(
      (candidate) =>
        candidate.managerEmployeeId === id && candidate.deletedAt === null,
    );
    if (hasRole || this.hasActiveMapping('entity-employee', id)) {
      throw new AppClientError(
        'softDeleteEmployee',
        'CONSTRAINT_VIOLATION',
        new Error(`Employee ${id} still has an active role or System Mapping`),
      );
    }
    this.employees.set(id, {
      ...employee,
      deletedAt: new Date().toISOString(),
    });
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

  private hasActiveMapping(entityId: string, internalId: string): boolean {
    return [...this.mappings.keys()].some((key) => {
      const [mappedEntityId, mappedInternalId] = JSON.parse(key) as string[];
      return mappedEntityId === entityId && mappedInternalId === internalId;
    });
  }

  private hasActivePerson(id: string): boolean {
    const person = this.people.get(id);
    return person !== undefined && person.deletedAt === null;
  }

  private hasActiveEmployee(id: string): boolean {
    const employee = this.employees.get(id);
    return employee !== undefined && employee.deletedAt === null;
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
