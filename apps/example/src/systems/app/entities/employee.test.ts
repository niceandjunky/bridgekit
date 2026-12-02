// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { ZodError } from 'zod';
import {
  EmployeeMatchingRules,
  deriveMatchingRules,
  loadMatchingRules,
  matchRecords,
  type MatchingRules,
} from './employee.js';

describe('employee matching rules', () => {
  it('configures the employee identity fields', () => {
    expect(EmployeeMatchingRules).toEqual({
      fullMatch: [
        ['firstName', 'lastName'],
        ['email'],
        ['employeeId'],
      ],
      partialMatch: [],
      normalisation: {
        employeeId: 'trim-lowercase',
        firstName: 'trim-lowercase',
        lastName: 'trim-lowercase',
        email: 'trim-lowercase',
      },
      authoritativeSystems: {
        employeeId: ['hr'],
        firstName: ['hr'],
        lastName: ['hr'],
        email: ['hr'],
      },
    });
  });

  it.each([
    ['employeeId', { employeeId: ' EMP-42 ' }, { employeeId: 'emp-42' }],
    ['email', { email: ' ADA@Example.com ' }, { email: 'ada@example.com' }],
    [
      'name pair',
      { firstName: ' Ada ', lastName: 'LOVELACE' },
      { firstName: 'ada', lastName: 'lovelace' },
    ],
  ])('maps a unique %s match', (_alternative, recordA, recordB) => {
    expect(matchRecords(recordA, recordB, EmployeeMatchingRules)).toBe(
      'MAPPED',
    );
  });

  it('requests review when another populated identity field conflicts', () => {
    expect(matchRecords(
      {
        employeeId: 'emp-42',
        email: 'ada@example.com',
        firstName: 'Ada',
        lastName: 'Lovelace',
      },
      {
        employeeId: 'emp-42',
        email: 'other@example.com',
        firstName: 'Ada',
        lastName: 'Lovelace',
      },
      EmployeeMatchingRules,
    )).toBe('PENDING_MANUAL_REVIEW');
  });

  it('ignores empty identity fields when another alternative matches', () => {
    expect(matchRecords(
      { employeeId: 'emp-42', email: '   ' },
      { employeeId: 'EMP-42', email: 'ada@example.com' },
      EmployeeMatchingRules,
    )).toBe('MAPPED');
  });

  it('maps records when every full-match field is strictly equal', () => {
    const recordA = {
      firstName: 'Ada',
      lastName: 'Lovelace',
      email: 'ada@example.com',
    };
    const recordB = { ...recordA };

    expect(matchRecords(recordA, recordB, EmployeeMatchingRules)).toBe(
      'MAPPED',
    );
  });

  it('gives a full match precedence over a matching partial rule', () => {
    const record = {
      firstName: 'Ada',
      lastName: 'Lovelace',
      email: 'ada@example.com',
    };

    expect(matchRecords(record, record, EmployeeMatchingRules)).toBe('MAPPED');
  });

  it('requests manual review when only an allowed partial field matches', () => {
    const recordA = {
      firstName: 'Ada',
      lastName: 'Lovelace',
      email: 'ada@example.com',
    };
    const recordB = {
      firstName: 'Augusta',
      lastName: 'King',
      email: 'ada@example.com',
    };

    expect(matchRecords(recordA, recordB, EmployeeMatchingRules)).toBe(
      'PENDING_MANUAL_REVIEW',
    );
  });

  it('returns unmapped when no full or partial field matches', () => {
    const rules = {
      fullMatch: ['employeeId', 'email'],
      partialMatch: ['email'],
    };

    expect(
      matchRecords(
        { employeeId: 1, email: 'one@example.com' },
        { employeeId: 2, email: 'two@example.com' },
        rules,
      ),
    ).toBe('UNMAPPED');
  });

  it('preserves full-match conjunction and partial conflict handling', () => {
    const rules = {
      fullMatch: ['employeeId', 'email'],
      partialMatch: ['phone', 'employeeNumber'],
    };

    expect(
      matchRecords(
        { employeeId: 1, email: 'one@example.com', phone: '123' },
        { employeeId: 1, email: 'one@example.com', phone: '456' },
        rules,
      ),
    ).toBe('PENDING_MANUAL_REVIEW');

    expect(
      matchRecords(
        { employeeId: 1, email: 'one@example.com', phone: '123' },
        { employeeId: 2, email: 'one@example.com', phone: '123' },
        rules,
      ),
    ).toBe('PENDING_MANUAL_REVIEW');
  });

  it('normalises registry-backed employee identity fields before matching', () => {
    expect(matchRecords(
      {
        firstName: ' Ada ',
        lastName: 'Lovelace',
        email: 'Ada@Example.com ',
      },
      {
        firstName: 'ada',
        lastName: ' lovelace ',
        email: 'ada@example.com',
      },
      EmployeeMatchingRules,
    )).toBe('MAPPED');
  });

  it('retains configured matching fields without normalisation metadata', () => {
    expect(deriveMatchingRules([{
      name: 'employeeNumber',
      type: 'string',
      persistence: 'persistent',
      matchingRole: 'full',
      authoritativeSystems: ['hr'],
    }])).toEqual({
      fullMatch: [['employeeNumber']],
      partialMatch: [],
      normalisation: { employeeNumber: 'none' },
      authoritativeSystems: { employeeNumber: ['hr'] },
    });
  });

  it('does not infer a full match for partial-only definitions', () => {
    const rules = deriveMatchingRules([{
      name: 'email',
      type: 'string',
      persistence: 'persistent',
      matchingRole: 'partial',
      normalisation: 'trim-lowercase',
      authoritativeSystems: ['hr'],
    }]);

    expect(matchRecords({}, {}, rules)).toBe('UNMAPPED');
    expect(matchRecords(
      { email: 'shared@example.com' },
      { email: ' SHARED@example.com ' },
      rules,
    )).toBe('PENDING_MANUAL_REVIEW');
  });

  it('does not let normalised empty values invalidate a name match', () => {
    expect(matchRecords(
      { email: '   ', firstName: 'Ada', lastName: 'Lovelace' },
      { email: '   ', firstName: 'Ada', lastName: 'Lovelace' },
      EmployeeMatchingRules,
    )).toBe('MAPPED');
  });

  it.each([
    ['null', null],
    ['undefined', undefined],
    ['object', { id: 1 }],
    ['array', ['id']],
  ])('does not match %s values even when both sides share them', (_type, value) => {
    const rules = {
      fullMatch: ['value'],
      partialMatch: ['value'],
    };

    expect(matchRecords({ value }, { value }, rules)).toBe('UNMAPPED');
  });

  it('does not match missing fields or inherited fields', () => {
    const rules = {
      fullMatch: ['value'],
      partialMatch: ['value'],
    };
    const inherited = {};
    Object.setPrototypeOf(inherited, { value: 'same' });

    expect(matchRecords({}, {}, rules)).toBe('UNMAPPED');
    expect(matchRecords(inherited, inherited, rules)).toBe('UNMAPPED');
  });

  it.each([
    ['string with special characters', `O'Neil+test@example.com`],
    ['number', 42],
    ['boolean', false],
    ['bigint', 42n],
  ])('matches the same primitive %s value strictly', (_type, value) => {
    const rules = {
      fullMatch: ['value'],
      partialMatch: [],
    };

    expect(matchRecords({ value }, { value }, rules)).toBe('MAPPED');
  });

  it('does not coerce different primitive values', () => {
    const rules = {
      fullMatch: ['value'],
      partialMatch: ['value'],
    };

    expect(matchRecords({ value: 42 }, { value: '42' }, rules)).toBe(
      'UNMAPPED',
    );
    expect(matchRecords({ value: 1 }, { value: true }, rules)).toBe(
      'UNMAPPED',
    );
  });

  it('does not treat dotted field names as nested paths', () => {
    const rules = {
      fullMatch: ['profile.email'],
      partialMatch: [],
    };

    expect(
      matchRecords(
        { profile: { email: 'same@example.com' } },
        { profile: { email: 'same@example.com' } },
        rules,
      ),
    ).toBe('UNMAPPED');
  });

  it('loads valid rules, including an empty partial-match list', () => {
    expect(
      loadMatchingRules({
        fullMatch: ['email'],
        partialMatch: [],
      }),
    ).toEqual({
      fullMatch: ['email'],
      partialMatch: [],
    });
  });

  it('loads partial-only rules for future entity definitions', () => {
    expect(loadMatchingRules({
      fullMatch: [],
      partialMatch: ['email'],
    })).toEqual({
      fullMatch: [],
      partialMatch: ['email'],
    });
  });

  it('allows the same field in full and partial match lists', () => {
    expect(
      loadMatchingRules({
        fullMatch: ['email'],
        partialMatch: ['email'],
      }),
    ).toEqual({
      fullMatch: ['email'],
      partialMatch: ['email'],
    });
  });

  it.each([
    ['missing full-match fields', { partialMatch: [] }],
    ['empty full-match fields', { fullMatch: [], partialMatch: [] }],
    ['empty full-match name', { fullMatch: [''], partialMatch: [] }],
    ['empty partial-match name', { fullMatch: ['email'], partialMatch: [''] }],
    [
      'duplicate full-match fields',
      { fullMatch: ['email', 'email'], partialMatch: [] },
    ],
    [
      'duplicate partial-match fields',
      { fullMatch: ['email'], partialMatch: ['name', 'name'] },
    ],
    ['non-string field', { fullMatch: [1], partialMatch: [] }],
    ['non-array fields', { fullMatch: 'email', partialMatch: [] }],
  ])('throws a ZodError for %s', (_description, input) => {
    expect(() => loadMatchingRules(input)).toThrow(ZodError);
  });

  it('does not mutate records or rules while matching', () => {
    const recordA = Object.freeze({
      email: 'ada@example.com',
      firstName: 'Ada',
      lastName: 'Lovelace',
    });
    const recordB = Object.freeze({ ...recordA });
    const rules: MatchingRules = {
      fullMatch: ['firstName', 'lastName', 'email'],
      partialMatch: ['email'],
    };
    Object.freeze(rules.fullMatch);
    Object.freeze(rules.partialMatch);
    Object.freeze(rules);

    expect(
      matchRecords(recordA, recordB, rules),
    ).toBe('MAPPED');
  });
});
