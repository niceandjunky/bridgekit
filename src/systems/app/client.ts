// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';
import type { AppPersistence } from '../../engine/persistence/database.js';
import {
  AppClientError,
  type AppMappingFixture,
} from '../../engine/webhooks/app-client.js';
import {
  AppDatabaseClient as EngineAppDatabaseClient,
  MockAppClient as EngineMockAppClient,
} from '../../engine/webhooks/app-client.js';
import {
  EntityPersistenceRegistry,
  mergeEntityPersistenceContributions,
  type EntityPersistenceContribution,
  type EntityRepository,
} from '../../engine/contracts/entity-persistence.js';
import {
  personEmployeeEntityPersistence,
  type CanonicalEmployee,
  type CanonicalPerson,
  type EmployeeProjection,
  type PersonProjection,
} from './entity-persistence.js';

export interface PersonEmployeeAppClient {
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
}

export class AppDatabaseClient
  extends EngineAppDatabaseClient
  implements PersonEmployeeAppClient {
  private readonly repositories: EntityPersistenceRegistry;

  public constructor(
    database: AppPersistence,
    contribution: EntityPersistenceContribution =
      personEmployeeEntityPersistence,
  ) {
    const hostContribution = contribution === personEmployeeEntityPersistence
      ? contribution
      : mergeEntityPersistenceContributions(
        personEmployeeEntityPersistence,
        contribution,
      );
    super(database, hostContribution);
    this.repositories = new EntityPersistenceRegistry(hostContribution);
    this.hostDatabase = database;
  }

  private readonly hostDatabase: AppPersistence;

  public async createPerson(
    projection: PersonProjection,
  ): Promise<CanonicalPerson> {
    return this.run('createPerson', () =>
      this.personRepository.create(this.hostDatabase, projection));
  }

  public async loadPerson(id: string): Promise<CanonicalPerson | null> {
    return this.run('loadPerson', () =>
      this.personRepository.load(this.hostDatabase, id));
  }

  public async updatePersonProjection(
    id: string,
    projection: PersonProjection,
  ): Promise<void> {
    await this.run('updatePersonProjection', () =>
      this.personRepository.update(this.hostDatabase, id, projection));
  }

  public async createEmployee(
    projection: EmployeeProjection,
  ): Promise<CanonicalEmployee> {
    return this.run('createEmployee', () =>
      this.employeeRepository.create(this.hostDatabase, projection));
  }

  public async loadEmployee(id: string): Promise<CanonicalEmployee | null> {
    return this.run('loadEmployee', () =>
      this.employeeRepository.load(this.hostDatabase, id));
  }

  public async updateEmployeeProjection(
    id: string,
    projection: Partial<EmployeeProjection>,
  ): Promise<void> {
    await this.run('updateEmployeeProjection', () =>
      this.employeeRepository.update(this.hostDatabase, id, projection));
  }

  public async softDeletePerson(id: string): Promise<void> {
    await this.run('softDeletePerson', () =>
      this.personRepository.softDelete(this.hostDatabase, id));
  }

  public async softDeleteEmployee(id: string): Promise<void> {
    await this.run('softDeleteEmployee', () =>
      this.employeeRepository.softDelete(this.hostDatabase, id));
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
    return this.repositories.getRepositoryForEntity('Person');
  }

  private get employeeRepository(): EntityRepository<
    CanonicalEmployee,
    EmployeeProjection,
    Partial<EmployeeProjection>
  > {
    return this.repositories.getRepositoryForEntity('Employee');
  }
}

export class MockAppClient
  extends EngineMockAppClient
  implements PersonEmployeeAppClient {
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
      projection.managerEmployeeId !== undefined
      && projection.managerEmployeeId !== null
      && !this.hasActiveEmployee(projection.managerEmployeeId)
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
      projection.personId !== undefined
      && !this.hasActivePerson(projection.personId)
    ) {
      throw new Error(`Active Person ${projection.personId} was not found`);
    }
    if (
      projection.managerEmployeeId !== undefined
      && projection.managerEmployeeId !== null
      && !this.hasActiveEmployee(projection.managerEmployeeId)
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
