// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';
import {
  AppClientError,
  AppDatabaseClient as EngineAppDatabaseClient,
  MockAppClient as EngineMockAppClient,
  type AppMappingFixture,
} from '../../src/webhooks/app-client.js';
import type { AppPersistence } from '../../src/persistence/database.js';
import {
  EntityPersistenceRegistry,
  mergeEntityPersistenceContributions,
  type EntityPersistenceContribution,
  type EntityRepository,
} from '../../src/contracts/entity-persistence.js';
import {
  fixtureEntityPersistence,
  type CanonicalEmployee,
  type CanonicalPerson,
  type EmployeeProjection,
  type PersonProjection,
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

  public async createPerson(
    projection: PersonProjection,
  ): Promise<CanonicalPerson> {
    return this.run('createPerson', () =>
      this.personRepository.create(this.database, projection));
  }

  public async loadPerson(id: string): Promise<CanonicalPerson | null> {
    return this.run('loadPerson', () =>
      this.personRepository.load(this.database, id));
  }

  public async updatePersonProjection(
    id: string,
    projection: PersonProjection,
  ): Promise<void> {
    await this.run('updatePersonProjection', () =>
      this.personRepository.update(this.database, id, projection));
  }

  public async createEmployee(
    projection: EmployeeProjection,
  ): Promise<CanonicalEmployee> {
    return this.run('createEmployee', () =>
      this.employeeRepository.create(this.database, projection));
  }

  public async loadEmployee(id: string): Promise<CanonicalEmployee | null> {
    return this.run('loadEmployee', () =>
      this.employeeRepository.load(this.database, id));
  }

  public async updateEmployeeProjection(
    id: string,
    projection: Partial<EmployeeProjection>,
  ): Promise<void> {
    await this.run('updateEmployeeProjection', () =>
      this.employeeRepository.update(this.database, id, projection));
  }

  public async softDeletePerson(id: string): Promise<void> {
    await this.run('softDeletePerson', () =>
      this.personRepository.softDelete(this.database, id));
  }

  public async softDeleteEmployee(id: string): Promise<void> {
    await this.run('softDeleteEmployee', () =>
      this.employeeRepository.softDelete(this.database, id));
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

  private get personRepository(): EntityRepository<
    CanonicalPerson,
    PersonProjection
  > {
    return this.fixtureRepositories.getRepositoryForEntity('Person');
  }

  private get employeeRepository(): EntityRepository<
    CanonicalEmployee,
    EmployeeProjection,
    Partial<EmployeeProjection>
  > {
    return this.fixtureRepositories.getRepositoryForEntity('Employee');
  }
}

export class FixtureMockAppClient extends EngineMockAppClient {
  private readonly people = new Map<string, CanonicalPerson>();
  private readonly employees = new Map<string, CanonicalEmployee>();

  public constructor(fixtures: readonly AppMappingFixture[] = []) {
    super(fixtures);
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
      employeeId: projection.employeeId?.trim().toLowerCase() ?? null,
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
      ...(projection.employeeId === undefined
        ? {}
        : {
            employeeId: projection.employeeId?.trim().toLowerCase() ?? null,
          }),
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

  private hasActivePerson(id: string): boolean {
    const person = this.people.get(id);
    return person !== undefined && person.deletedAt === null;
  }

  private hasActiveEmployee(id: string): boolean {
    const employee = this.employees.get(id);
    return employee !== undefined && employee.deletedAt === null;
  }
}
