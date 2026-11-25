import { randomUUID } from 'crypto';
import type { AppPersistence } from '../db/database.js';

export type AppIdentifier = string | number;

export type AppClientErrorReason =
  | 'MAPPING_NOT_FOUND'
  | 'DATABASE_UNAVAILABLE'
  | 'CONSTRAINT_VIOLATION';

export class AppClientError extends Error {
  public readonly cause: unknown;

  public constructor(
    public readonly operation: 'getMapping' | 'createMapping',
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
  operation: 'getMapping' | 'createMapping',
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
  getMapping(
    entity_id: AppIdentifier,
    internal_id: AppIdentifier,
    target_system: string,
  ): Promise<AppIdentifier | null>;

  createMapping(
    entity_id: AppIdentifier,
    internal_id: AppIdentifier,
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
  public constructor(private readonly database: AppPersistence) {}

  public async getMapping(
    entity_id: AppIdentifier,
    internal_id: AppIdentifier,
    target_system: string,
  ): Promise<AppIdentifier | null> {
    try {
      const mapping = this.database.prepare(`
        SELECT target.external_id
        FROM mappings AS source
        INNER JOIN mappings AS target
          ON target.entity_id = source.entity_id
          AND target.internal_id = source.internal_id
          AND target.system_id = ?
          AND target.state = 'MAPPED'
        WHERE source.entity_id = ?
          AND (
            source.internal_id = ?
            OR source.external_id = ?
          )
          AND source.state = 'MAPPED'
        LIMIT 1
      `).get(
        target_system,
        String(entity_id),
        String(internal_id),
        String(internal_id),
      ) as { external_id: string } | undefined;

      return mapping?.external_id ?? null;
    } catch (error) {
      throw toAppClientError('getMapping', error);
    }
  }

  public async createMapping(
    entity_id: AppIdentifier,
    internal_id: AppIdentifier,
    target_system: string,
    external_id: AppIdentifier,
  ): Promise<void> {
    const entityId = String(entity_id);
    const internalId = String(internal_id);
    const externalId = String(external_id);

    try {
      this.database.transaction(() => {
      const updated = this.database.prepare(`
        UPDATE mappings
        SET external_id = ?, updated_at = CURRENT_TIMESTAMP
        WHERE entity_id = ?
          AND system_id = ?
          AND internal_id = ?
          AND state = 'MAPPED'
      `).run(externalId, entityId, target_system, internalId);

      if (updated.changes > 0) {
        return;
      }

      this.database.prepare(`
        INSERT INTO mappings (
          id, entity_id, system_id, internal_id, external_id, state
        ) VALUES (?, ?, ?, ?, ?, 'MAPPED')
        ON CONFLICT(entity_id, system_id, internal_id, external_id)
        DO UPDATE SET
          state = 'MAPPED',
          updated_at = CURRENT_TIMESTAMP
      `).run(
        randomUUID(),
        entityId,
        target_system,
        internalId,
        externalId,
      );
      })();
    } catch (error) {
      throw toAppClientError('createMapping', error);
    }
  }
}

export class MockAppClient implements AppClient {
  private readonly mappings = new Map<string, AppIdentifier>();

  public constructor(fixtures: readonly AppMappingFixture[] = []) {
    for (const fixture of fixtures) {
      this.setMapping(fixture);
    }
  }

  public async getMapping(
    entity_id: AppIdentifier,
    internal_id: AppIdentifier,
    target_system: string,
  ): Promise<AppIdentifier | null> {
    return this.mappings.get(
      mappingKey(entity_id, internal_id, target_system),
    ) ?? null;
  }

  public async createMapping(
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

  private setMapping(fixture: AppMappingFixture): void {
    this.mappings.set(
      mappingKey(
        fixture.entity_id,
        fixture.internal_id,
        fixture.target_system,
      ),
      fixture.external_id,
    );
  }
}
