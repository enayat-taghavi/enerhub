import { describe, expect, it, vi } from 'vitest';
import { askBankWarnings, bankMismatchTitle, bankSaveWarnings, isMismatchedBankAccount } from './bank-save-check';

describe('bank-save-check', () => {
  it('blocking issue notifies and returns null', () => {
    const notify = vi.fn();
    expect(bankSaveWarnings([{ level: 'block', message: 'کارت نادرست' } as any], ['w'], notify)).toBeNull();
    expect(notify).toHaveBeenCalledWith('کارت نادرست');
  });

  it('returns a copy of warnings when nothing blocks', () => {
    const notify = vi.fn();
    const src = ['الف'];
    const out = bankSaveWarnings([], src, notify);
    expect(out).toEqual(['الف']);
    expect(out).not.toBe(src);
    expect(notify).not.toHaveBeenCalled();
  });

  it('askBankWarnings only opens the dialog when there are warnings', async () => {
    const open = vi.fn().mockResolvedValue(true);
    expect(await askBankWarnings({ open } as any, [])).toBe(true);
    expect(open).not.toHaveBeenCalled();
    expect(await askBankWarnings(null, ['x'])).toBe(true);
    expect(await askBankWarnings({ open } as any, ['a', 'b'])).toBe(true);
    expect(open).toHaveBeenCalledWith(expect.objectContaining({ title: 'ثبت با وجود هشدار', message: 'a\nb' }));
    open.mockResolvedValue(false);
    expect(await askBankWarnings({ open } as any, ['a'])).toBe(false);
  });

  it('mismatch helpers', () => {
    expect(isMismatchedBankAccount({ mismatch_warnings: ['a'] })).toBe(true);
    expect(isMismatchedBankAccount({ mismatch_warnings: [] })).toBe(false);
    expect(isMismatchedBankAccount(null)).toBe(false);
    expect(bankMismatchTitle({ mismatch_warnings: ['a', 'b'] })).toBe('a · b');
  });
});
