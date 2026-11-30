import { describe, it, expect } from 'vitest';
import { archiveReadableCompanies, archiveSectionLevel, resolveArchiveCompanyId } from './archive-access';

const companiesWith = (opts: { superuser?: boolean; active?: number | null; list: Array<{ id: number; levels: Record<string, string> }> }) => ({
  isSuperuser: !!opts.superuser,
  activeCompanyId: opts.active ?? null,
  manageableCompanies: () => opts.list.map(c => ({ id: c.id, section_levels: c.levels })),
}) as any;

describe('archive access helpers', () => {
  const list: Array<{ id: number; levels: Record<string, string> }> = [
    { id: 1, levels: { docs_archive: 'none', founding_docs: 'write' } },
    { id: 2, levels: { docs_archive: 'read' } },
    { id: 3, levels: { docs_archive: 'write', docs_confidential: 'read' } },
  ];

  it('reads the archive and confidential levels per company; superuser writes everywhere', () => {
    const c = companiesWith({ list });
    expect(archiveSectionLevel(c, 1)).toBe('none');
    expect(archiveSectionLevel(c, 2)).toBe('read');
    expect(archiveSectionLevel(c, 3)).toBe('write');
    expect(archiveSectionLevel(c, 3, 'docs_confidential')).toBe('read');
    expect(archiveSectionLevel(c, 99)).toBe('none');
    expect(archiveSectionLevel(c, null)).toBe('none');
    expect(archiveSectionLevel(companiesWith({ superuser: true, list: [] }), 5)).toBe('write');
  });

  it('lists only companies whose archive is readable', () => {
    expect(archiveReadableCompanies(companiesWith({ list })).map(c => c.id)).toEqual([2, 3]);
    expect(archiveReadableCompanies(companiesWith({ superuser: true, list })).map(c => c.id)).toEqual([1, 2, 3]);
  });

  it('picks the requested company, then the active one, then the first readable one', () => {
    expect(resolveArchiveCompanyId(companiesWith({ active: 3, list }), 2)).toBe(2);
    expect(resolveArchiveCompanyId(companiesWith({ active: 3, list }), 1)).toBe(3);
    expect(resolveArchiveCompanyId(companiesWith({ active: 1, list }), null)).toBe(2);
    expect(resolveArchiveCompanyId(companiesWith({ active: null, list: [] }), 7)).toBeNull();
    expect(resolveArchiveCompanyId(companiesWith({ superuser: true, active: null, list: [] }), 7)).toBe(7);
  });
});
