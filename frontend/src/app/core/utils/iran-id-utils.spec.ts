import { describe, it, expect } from 'vitest';
import {
  NATIONAL_CODE_MESSAGES,
  cleanNationalCode,
  isValidIranMobile,
  isValidNationalCode,
  nationalCodeError,
  nationalCodeProblem,
  normalizeIranMobile
} from './iran-id-utils';

const fa = (s: string) => s.replace(/\d/g, d => String.fromCharCode(0x06f0 + Number(d)));

describe('iran-id-utils: national code', () => {
  it('accepts valid codes, also in Persian digits', () => {
    expect(isValidNationalCode('0010376488')).toBe(true);
    expect(isValidNationalCode(fa('0075301989'))).toBe(true);
    expect(nationalCodeError('0010376488')).toBeNull();
  });

  it('empty is not an error but not valid either', () => {
    expect(nationalCodeProblem('')).toBeNull();
    expect(nationalCodeError(null)).toBeNull();
    expect(isValidNationalCode('')).toBe(false);
  });

  it('reports length, repeated digits and check digit with the shared messages', () => {
    expect(nationalCodeProblem('12345')).toBe('length');
    expect(nationalCodeProblem('1111111111')).toBe('repeated');
    expect(nationalCodeProblem('0010376489')).toBe('checksum');
    expect(nationalCodeError('0010376489')).toBe(NATIONAL_CODE_MESSAGES.checksum);
  });

  it('padShort restores leading zeros like the server (Excel drops them)', () => {
    expect(cleanNationalCode('10376488', { padShort: true })).toBe('0010376488');
    expect(isValidNationalCode('10376488', { padShort: true })).toBe(true);
    expect(isValidNationalCode('10376488')).toBe(false);
  });
});

describe('iran-id-utils: mobile', () => {
  it('needs 11 digits starting with 09; Persian digits and separators are fine', () => {
    expect(isValidIranMobile('09121234567')).toBe(true);
    expect(isValidIranMobile(fa('0912-123-4567'))).toBe(true);
    expect(isValidIranMobile('9121234567')).toBe(false);
    expect(isValidIranMobile('0812123456')).toBe(false);
  });

  it('normalizeIranMobile turns +98 / 0098 / 98 / 9 prefixes into 09', () => {
    for (const raw of ['+989121234567', '00989121234567', '989121234567', '9121234567', fa('0912 123 4567')]) {
      expect(normalizeIranMobile(raw)).toBe('09121234567');
    }
  });
});
