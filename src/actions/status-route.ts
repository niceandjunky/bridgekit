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

    const params = paramsSchema.safeParse(request.params);
    const body = bodySchema.safeParse(request.body);
    if (!params.success || !body.success) {
      return reply.status(400).send({ error: 'Invalid request body' });
    }

    const result = db.prepare(`
      UPDATE actions
      SET status = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(body.data.status, params.data.id);

    if (result.changes === 0) {
      return reply.status(404).send({ error: 'Action not found' });
    }

    return reply.status(200).send({
      id: params.data.id,
      status: body.data.status,
    });
  });
}
