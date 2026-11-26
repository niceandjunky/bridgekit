// SPDX-License-Identifier: Apache-2.0
/**
 * Adapter Template: System C → Target System
 *
 * This file is a scaffold for adding new Adapter integrations to Bridgekit.
 * Copy this file and customize for your System C transformation.
 *
 * File naming: {sourceSystem}-{eventType}-to-{targetSystem}.adapter.ts
 * Example: recruitment-candidate-hired-to-hr.adapter.ts
 *
 * See GLOSSARY.md for domain terminology.
 * See ADR-0001 for the full Trigger-Action-Result architecture.
 */

import { z } from 'zod';

/**
 * INPUT CONTRACT: Shape of the raw webhook/poll payload from the source system.
 *
 * Example: If Recruitment sends a JSON webhook like:
 * { "id": "cand-123", "name": "Jane Doe", "status": "hired", "startDate": "2026-11-21" }
 *
 * Define the Zod schema below to validate it.
 */
const sourcePayloadSchema = z.object({
  id: z.string().uuid('Must be a valid UUID'),
  name: z.string().min(1, 'Name is required'),
  status: z.enum(['hired', 'rejected', 'pending']),
  startDate: z.string().datetime('Must be ISO 8601 datetime'),
  // Add more fields as needed from your source system
});

type SourcePayload = z.infer<typeof sourcePayloadSchema>;

/**
 * OUTPUT CONTRACT: Shape of the transformed Action, ready for the destination system.
 *
 * Example: If we're adapting Recruitment→HR, the HR system might expect:
 * { "firstName": "Jane", "lastName": "Doe", "role": "Engineer", "startDate": "2026-11-21" }
 *
 * Define this interface to match the destination system's API contract.
 */
interface TransformedPayload {
  firstName: string;
  lastName: string;
  role?: string; // Optional field (e.g., not all systems require role)
  startDate: string; // ISO 8601 date
  // Add more fields as needed for your destination system
}

/**
 * ADAPTER: Pure transformation function.
 *
 * Input: Trigger (webhook event or poll cycle)
 * Output: Action ready for dispatch, or throw if validation fails
 *
 * IMPORTANT: Adapters must be deterministic (same input = same output).
 * They are replayed during retries; side effects or randomness will break idempotency.
 */
export class TemplateSyncAdapter {
  /**
   * transform: Main entry point for the Trigger layer.
   *
   * @param trigger - The raw trigger event (webhook or poll cycle)
   * @returns Action object for the destination system, or void if skipped
   * @throws Error if validation fails (logged as FAILED in Core)
   */
  public static transform(trigger: {
    transactionId: string;
    sourceSystem: string;
    eventType: string;
    rawPayload: unknown;
  }): { targetSystem: string; transformedPayload: TransformedPayload } | void {
    // 1. Validate input against source schema
    let sourceData: SourcePayload;
    try {
      sourceData = sourcePayloadSchema.parse(trigger.rawPayload);
    } catch (error) {
      // Validation failed. Throw to signal an error.
      // The Trigger layer will catch this, log a FAILED Action to Core, and continue.
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`Invalid source payload: ${message}`, { cause: error });
    }

    // 2. Apply business logic to transform source → destination
    // Example: Extract name parts, map status to role
    const [firstName, ...lastNameParts] = sourceData.name.split(' ');
    const lastName = lastNameParts.join(' ') || 'Unknown';

    const role = this.mapStatusToRole(sourceData.status);

    // 3. Build the transformed payload for the destination system
    const transformedPayload: TransformedPayload = {
      firstName,
      lastName,
      role,
      startDate: sourceData.startDate,
    };

    // 4. Return the Action (Trigger layer will log it and dispatch it)
    return {
      targetSystem: 'hr', // Name of the destination system (e.g., 'hr', 'training', 'crm')
      transformedPayload,
    };

    // Note: If you want to skip this Trigger entirely (e.g., status is 'pending'),
    // return void or throw a specific error.
  }

  /**
   * Helper: Map source system concepts to destination system concepts.
   * This keeps transformation logic DRY and testable.
   */
  private static mapStatusToRole(status: string): string | undefined {
    switch (status) {
      case 'hired':
        return 'Employee';
      case 'rejected':
        return undefined; // Don't create a record for rejected candidates
      case 'pending':
        return 'Pending'; // Interim role while decision is pending
      default:
        throw new Error(`Unknown status: ${status}`);
    }
  }
}

/**
 * UNIT TESTS: Verify the adapter transforms correctly.
 *
 * Run with: npm test src/adapters/YOUR-ADAPTER.adapter.test.ts
 *
 * Tests should cover:
 * - Happy path: valid input → expected output
 * - Invalid input: malformed data → exception
 * - Edge cases: missing optional fields, boundary values, etc.
 * - Business logic: status mappings, name parsing, etc.
 */

// Example test suite (uncomment and adapt):
/*
import { describe, it, expect } from 'vitest';

describe('TemplateSyncAdapter', () => {
  it('should transform a valid source payload to destination format', () => {
    const trigger = {
      transactionId: 'uuid-123',
      sourceSystem: 'recruitment',
      eventType: 'candidate-hired',
      rawPayload: {
        id: '550e8400-e29b-41d4-a716-446655440000',
        name: 'Jane Doe',
        status: 'hired',
        startDate: '2026-11-21T00:00:00Z',
      },
    };

    const result = TemplateSyncAdapter.transform(trigger);

    expect(result).toEqual({
      targetSystem: 'hr',
      transformedPayload: {
        firstName: 'Jane',
        lastName: 'Doe',
        role: 'Employee',
        startDate: '2026-11-21T00:00:00Z',
      },
    });
  });

  it('should throw on invalid source payload', () => {
    const trigger = {
      transactionId: 'uuid-123',
      sourceSystem: 'recruitment',
      eventType: 'candidate-hired',
      rawPayload: {
        id: 'not-a-uuid',
        name: '',
        status: 'unknown-status',
      },
    };

    expect(() => TemplateSyncAdapter.transform(trigger)).toThrow();
  });

  it('should map rejected candidates to undefined role', () => {
    const trigger = {
      transactionId: 'uuid-124',
      sourceSystem: 'recruitment',
      eventType: 'candidate-hired',
      rawPayload: {
        id: '550e8400-e29b-41d4-a716-446655440001',
        name: 'John Smith',
        status: 'rejected',
        startDate: '2026-11-21T00:00:00Z',
      },
    };

    const result = TemplateSyncAdapter.transform(trigger);

    expect(result?.transformedPayload.role).toBeUndefined();
  });
});
*/

/**
 * REGISTRATION: Add this adapter to the registry.
 *
 * File: src/adapters/registry.ts (or wherever your registry lives)
 *
 * Example:
 * const adaptersRegistry = {
 *   'recruitment-candidate-hired-to-hr': TemplateSyncAdapter,
 *   'recruitment-candidate-hired-to-training': AnotherAdapter,
 *   // ... more adapters
 * };
 */

/**
 * CONFIGURATION (Optional): Polling & Retry Settings
 *
 * If this adapter is triggered by polling (not just webhooks),
 * add polling config here:
 *
 * export const pollingConfig = {
 *   interval: '1h',          // Poll every hour
 *   maxRetries: 3,           // Retry up to 3 times on failure
 *   retryBackoff: 'exponential', // Backoff strategy
 * };
 *
 * The Bree worker will read this config and schedule the polling.
 */

/**
 * MOCK MODE (Automatic)
 *
 * When MOCK_OUTBOUND=true (testing mode), the Trigger layer automatically:
 * 1. Calls this adapter.transform() (unchanged)
 * 2. Skips the actual HTTP call to the destination system
 * 3. Writes a simulated 200 OK Result to the APP Database
 *
 * Your adapter doesn't need to know about mocking.
 * This keeps adapters pure and testable in isolation.
 */

/**
 * NEXT STEPS for adding System C:
 *
 * 1. Copy this file to: src/adapters/{sourceSystem}-{eventType}-to-{targetSystem}.adapter.ts
 * 2. Update the schemas and business logic (sections 1–4 above)
 * 3. Write unit tests (section with @vitest)
 * 4. Register the adapter in src/adapters/registry.ts
 * 5. Add polling config if needed (optional section)
 * 6. Run: npm test -- {your-adapter}.adapter.test.ts
 * 7. Submit PR for review
 *
 * Questions? See ADR-0001 and GLOSSARY.md.
 */

export default TemplateSyncAdapter;
