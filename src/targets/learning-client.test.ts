import { describe, expect, it, vi } from 'vitest';
import { HttpLearningClient } from './learning-client.js';

describe('HttpLearningClient', () => {
  it('creates an employee with the stable idempotency key', async () => {
    const fetchRequest = vi.fn<typeof fetch>().mockResolvedValue(new Response(
      JSON.stringify({ id: 'learning-42' }),
      { status: 201, headers: { 'Content-Type': 'application/json' } },
    ));
    const client = new HttpLearningClient({
      baseUrl: 'https://learning.example.test/api',
      token: 'secret',
      fetch: fetchRequest,
    });

    const result = await client.createEmployee(
      { employeeId: 'employee-42', firstName: 'Avery' },
      'transaction-1#0',
    );

    expect(fetchRequest).toHaveBeenCalledOnce();
    expect(fetchRequest).toHaveBeenCalledWith(
      'https://learning.example.test/api/employees',
      expect.objectContaining({
        method: 'POST',
        headers: {
          'Authorization': 'Bearer secret',
          'Content-Type': 'application/json',
          'Idempotency-Key': 'transaction-1#0',
        },
        body: JSON.stringify({ employeeId: 'employee-42', firstName: 'Avery' }),
      }),
    );
    expect(result).toEqual({
      httpStatus: 201,
      body: { id: 'learning-42' },
      externalId: 'learning-42',
    });
  });

  it('preserves a known non-JSON HTTP response for status classification', async () => {
    const client = new HttpLearningClient({
      baseUrl: 'https://learning.example.test/api',
      token: 'secret',
      fetch: vi.fn<typeof fetch>().mockResolvedValue(new Response(
        'invalid employee',
        { status: 422 },
      )),
    });

    await expect(client.createEmployee(
      { employeeId: 'employee-42' },
      'transaction-1#0',
    )).resolves.toEqual({
      httpStatus: 422,
      body: 'invalid employee',
    });
  });
});
