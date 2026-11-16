import { describe, it, expect } from 'vitest';
import { reminderPresets } from './chat-reminder-presets';

describe('reminderPresets (C5)', () => {
  const at = (list: ReturnType<typeof reminderPresets>, key: string) => list.find(p => p.key === key);

  it('1. at 10:00 includes today 18:00', () => {
    const now = new Date(2026, 10, 7, 10, 0, 0);
    const p = at(reminderPresets(now), 'today18');
    expect(p).toBeTruthy();
    expect(p!.at.getTime()).toBe(new Date(2026, 10, 7, 18, 0, 0).getTime());
  });

  it('2. at 19:00 excludes today 18:00', () => {
    const now = new Date(2026, 10, 7, 19, 0, 0);
    expect(at(reminderPresets(now), 'today18')).toBeUndefined();
  });

  it('3. exactly 18:00 excludes today 18:00 (not in the future)', () => {
    const now = new Date(2026, 10, 7, 18, 0, 0);
    expect(at(reminderPresets(now), 'today18')).toBeUndefined();
  });

  it('4. tomorrow is the next day at 08:00, also across a month end', () => {
    const now = new Date(2026, 10, 30, 23, 30, 0);
    const p = at(reminderPresets(now), 'tomorrow8')!;
    expect(p.at.getTime()).toBe(new Date(2026, 11, 1, 8, 0, 0).getTime());
  });

  it('5. 20 minutes and 1 hour are exact offsets', () => {
    const now = new Date(2026, 10, 7, 10, 0, 0);
    const list = reminderPresets(now);
    expect(at(list, 'plus20m')!.at.getTime() - now.getTime()).toBe(20 * 60_000);
    expect(at(list, 'plus1h')!.at.getTime() - now.getTime()).toBe(60 * 60_000);
  });

  it('6. every preset is in the future with a Persian label', () => {
    const now = new Date(2026, 10, 7, 23, 59, 0);
    for (const p of reminderPresets(now)) {
      expect(p.at.getTime()).toBeGreaterThan(now.getTime());
      expect(p.label.length).toBeGreaterThan(0);
    }
  });
});
