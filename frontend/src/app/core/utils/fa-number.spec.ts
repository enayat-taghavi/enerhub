import { describe, it, expect } from 'vitest';
import { faNumber } from './fa-number';

describe('faNumber', () => {
  it('formats numbers like toLocaleString("fa-IR")', () => {
    expect(faNumber(1234567)).toBe((1234567).toLocaleString('fa-IR'));
    expect(faNumber(0)).toBe('۰');
    expect(faNumber('2500')).toBe((2500).toLocaleString('fa-IR'));
  });

  it('passes options through', () => {
    expect(faNumber(1405, { useGrouping: false })).toBe('۱۴۰۵');
    expect(faNumber(5, { minimumIntegerDigits: 2, useGrouping: false })).toBe('۰۵');
  });

  it('returns empty for missing values and the input for non-numbers', () => {
    expect(faNumber(null)).toBe('');
    expect(faNumber(undefined)).toBe('');
    expect(faNumber('')).toBe('');
    expect(faNumber('abc')).toBe('abc');
  });
});
