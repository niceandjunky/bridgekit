// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from 'vitest';
import { HttpLearningEmployeeSource } from './learning-employee-source.js';

describe('HttpLearningEmployeeSource', () => {
  it('collects an unfiltered paginated Employee snapshot', async () => {
    const fetchRequest = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({
        employees: [{ id: 'learning-1', email: 'ada@example.com' }],
        nextPage: 'page-2',
      }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        employees: [{ id: 'learning-2', email: 'grace@example.com' }],
        nextPage: null,
      }), { status: 200 }));

    const source = new HttpLearningEmployeeSource({
      baseUrl: 'https://learning.example.test/api',
      token: 'secret',
      fetch: fetchRequest,
    });

    await expect(source.listEmployees()).resolves.toEqual([
      { id: 'learning-1', email: 'ada@example.com' },
      { id: 'learning-2', email: 'grace@example.com' },
    ]);
    expect(fetchRequest).toHaveBeenNthCalledWith(
      1,
      'https://learning.example.test/api/employees?page=1',
      expect.objectContaining({
        headers: { Authorization: 'Bearer secret' },
      }),
    );
    expect(fetchRequest).toHaveBeenNthCalledWith(
      2,
      'https://learning.example.test/api/employees?page=page-2',
      expect.objectContaining({
        headers: { Authorization: 'Bearer secret' },
      }),
    );
  });

  it('rejects duplicate pages instead of publishing an incomplete loop', async () => {
    const fetchRequest = vi.fn<typeof fetch>().mockImplementation(async () =>
      new Response(
        JSON.stringify({
          employees: [{ id: 'learning-1' }],
          nextPage: 'page-2',
        }),
        { status: 200 },
      ),
    );
    const source = new HttpLearningEmployeeSource({
      baseUrl: 'https://learning.example.test',
      token: 'secret',
      fetch: fetchRequest,
    });

    await expect(source.listEmployees()).rejects.toThrow(
      'Learning Employee snapshot pagination loop',
    );
  });

  it('rejects a contract-invalid Employee row', async () => {
    const source = new HttpLearningEmployeeSource({
      baseUrl: 'https://learning.example.test',
      token: 'secret',
      fetch: vi.fn<typeof fetch>().mockResolvedValue(new Response(
        JSON.stringify({
          employees: [{ id: 42, email: 'not-an-email' }],
          nextPage: null,
        }),
        { status: 200 },
      )),
    });

    await expect(source.listEmployees()).rejects.toThrow(
      'Learning Employee snapshot page is invalid',
    );
  });

  it('normalizes nullable optional Employee fields as absent', async () => {
    const source = new HttpLearningEmployeeSource({
      baseUrl: 'https://learning.example.test',
      token: 'secret',
      fetch: vi.fn<typeof fetch>().mockResolvedValue(new Response(
        JSON.stringify({
          employees: [{
            id: 'learning-1',
            employeeId: null,
            email: null,
            firstName: null,
            lastName: null,
            department: null,
            startDate: null,
            managerId: null,
          }],
          nextPage: null,
        }),
        { status: 200 },
      )),
    });

    await expect(source.listEmployees()).resolves.toEqual([
      { id: 'learning-1' },
    ]);
  });

  it('returns a complete empty page in mock outbound mode', async () => {
    const source = new HttpLearningEmployeeSource({
      baseUrl: 'https://learning.example.test',
      mockOutbound: true,
    });

    await expect(source.listEmployees()).resolves.toEqual([]);
  });
});
