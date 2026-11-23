import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { DatabaseConnection } from '../db/database.js';

const paramsSchema = z.object({
  id: z.string().min(1),
});

const bodySchema = z.object({
  status: z.enum(['SHIPPED', 'FAILED']),
});

export function registerActionStatusRoute(
  fastify: FastifyInstance,
  db: DatabaseConnection,
  overrideToken?: string
): void {
  fastify.put('/actions/:id/status', async (request, reply) => {
    if (!overrideToken || request.headers.authorization !== `Bearer ${overrideToken}`) {
      return reply.status(401).send({ error: 'Unauthorized' });
    }

    const parsedParams = paramsSchema.safeParse(request.params);
    const parsedBody = bodySchema.safeParse(request.body);
    if (!parsedParams.success || !parsedBody.success) {
      return reply.status(400).send({ error: 'Invalid request body' });
    }

    const updateAction = db.prepare(`
      UPDATE actions
      SET status = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `);
    const result = updateAction.run(parsedBody.data.status, parsedParams.data.id);

    if (result.changes === 0) {
      return reply.status(404).send({ error: 'Action not found' });
    }

    if (parsedBody.data.status === 'SHIPPED') {
      db.prepare(`
        UPDATE triggers
        SET shipped_to_core_at = CURRENT_TIMESTAMP
        WHERE id = (
          SELECT transaction_id
          FROM actions
          WHERE id = ?
        )
          AND NOT EXISTS (
            SELECT 1
            FROM actions
            WHERE transaction_id = (
              SELECT transaction_id
              FROM actions
              WHERE id = ?
            )
              AND status != 'SHIPPED'
          )
      `).run(parsedParams.data.id, parsedParams.data.id);
    }

    return reply.status(200).send({
      id: parsedParams.data.id,
      status: parsedBody.data.status,
    });
  });
}
