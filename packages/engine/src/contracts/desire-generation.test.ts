// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import {
  compareSourceVersions,
  sourceVersionFromObservation,
} from './desire-generation.js';

describe('desired generation source versions', () => {
  it.each([
    [
      { sourceVersion: { kind: 'timestamp', value: '2026-11-30T06:00:00Z' } },
      { kind: 'timestamp', value: '2026-11-30T06:00:00Z' },
    ],
    [
      { version: 12 },
      { kind: 'integer', value: '12' },
    ],
    [
      { updatedAt: '2026-11-30T06:00:00Z' },
      { kind: 'timestamp', value: '2026-11-30T06:00:00Z' },
    ],
  ])('extracts an explicit ordering contract', (metadata, expected) => {
    expect(sourceVersionFromObservation(metadata)).toEqual(expected);
  });

  it('does not infer ordering from an untyped legacy source version', () => {
    expect(sourceVersionFromObservation({
      sourceVersion: '2026-11-30T06:00:00Z',
    })).toBeUndefined();
  });

  it.each([
    [{ version: 'release-12' }, 'Observation version must be an integer'],
    [{ updatedAt: 'not-a-date' }, 'Observation updatedAt must be a timestamp'],
  ])('rejects malformed version metadata', (metadata, message) => {
    expect(() => sourceVersionFromObservation(metadata)).toThrow(message);
  });

  it('compares values within an explicit ordering kind', () => {
    expect(compareSourceVersions(
      { kind: 'integer', value: '10' },
      { kind: 'integer', value: '2' },
    )).toBe(1);
    expect(compareSourceVersions(
      { kind: 'timestamp', value: '2026-11-29T06:00:00Z' },
      { kind: 'timestamp', value: '2026-11-30T06:00:00Z' },
    )).toBe(-1);
  });

  it.each([
    { kind: 'integer', value: '12' },
    { kind: 'timestamp', value: '2026-11-30T06:00:00Z' },
  ] as const)('returns a tie for equal $kind source versions', (version) => {
    expect(compareSourceVersions(version, version)).toBe(0);
  });

  it('rejects comparisons across ordering kinds', () => {
    expect(() => compareSourceVersions(
      { kind: 'integer', value: '1' },
      { kind: 'timestamp', value: '2026-11-30T06:00:00Z' },
    )).toThrow('Cannot compare source versions of kind integer and timestamp');
  });
});
