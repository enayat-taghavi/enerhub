import { describe, it, expect } from 'vitest';
import { safeAppReturnUrl } from './safe-return-url';

describe('safeAppReturnUrl', () => {
  it('accepts internal app paths with query', () => {
    expect(safeAppReturnUrl('/app/finance/employee-petty-cash?statement=12')).toBe('/app/finance/employee-petty-cash?statement=12');
    expect(safeAppReturnUrl('  /app/dashboard  ')).toBe('/app/dashboard');
  });

  it('rejects external, scheme, protocol-relative and non-app urls', () => {
    for (const bad of [
      'https://evil.example.com',
      'javascript:alert(1)',
      '//evil.example.com/app/x',
      '/app//evil.example.com',
      '/app/\\evil',
      '/elsewhere',
      '/app',
      'app/finance',
      '/app/x\nSet-Cookie',
      '',
    ]) {
      expect(safeAppReturnUrl(bad)).toBeNull();
    }
  });

  it('rejects non-string values', () => {
    expect(safeAppReturnUrl(null)).toBeNull();
    expect(safeAppReturnUrl(undefined)).toBeNull();
    expect(safeAppReturnUrl(['/app/x'])).toBeNull();
    expect(safeAppReturnUrl(42)).toBeNull();
  });
});
