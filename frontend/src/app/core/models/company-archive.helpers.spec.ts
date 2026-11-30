import { describe, it, expect } from 'vitest';
import {
  archiveTitleKey,
  archiveTypeKey,
  findSimilarTypes,
  parseArchiveTypeKey,
  typesForLevel,
} from './company-archive.helpers';
import { ArchiveDocumentType } from './company-archive.model';

function makeType(overrides: Partial<ArchiveDocumentType> = {}): ArchiveDocumentType {
  return {
    id: null,
    code: 'statute',
    title: 'اساسنامه',
    levels: ['company'],
    has_expiry: false,
    is_builtin: true,
    is_active: true,
    ...overrides,
  };
}

describe('company-archive helpers', () => {
  it('archiveTitleKey normalizes Arabic yeh, alef maksura, Arabic kaf, and Latin case', () => {
    const arabicInput = '\u0643\u062A\u0627\u0628\u064A \u0645\u0648\u0633\u0649 ISO';
    const persianExpected = '\u06A9\u062A\u0627\u0628\u06CC\u0645\u0648\u0633\u06CCiso';

    expect(archiveTitleKey(arabicInput)).toBe(persianExpected);
  });

  it('archiveTitleKey treats half-space, space, LRM/RLM, and joined forms as equal', () => {
    const withHalfSpace = 'صورت\u200Cوضعیت';
    const withSpace = 'صورت وضعیت';
    const joined = 'صورتوضعیت';
    const withMarkers = '\u200Fصورت\u200E وضعیت';

    expect(archiveTitleKey(withHalfSpace)).toBe('صورتوضعیت');
    expect(archiveTitleKey(withSpace)).toBe('صورتوضعیت');
    expect(archiveTitleKey(joined)).toBe('صورتوضعیت');
    expect(archiveTitleKey(withMarkers)).toBe('صورتوضعیت');
  });

  it('archiveTitleKey strips tatweel characters', () => {
    expect(archiveTitleKey('م\u0640\u0640جوز ب\u0640هره\u200Cبرداری')).toBe('مجوزبهرهبرداری');
  });

  it('typesForLevel filters by level and excludes inactive types unless includeInactive is true', () => {
    const types: ArchiveDocumentType[] = [
      makeType({ code: 'statute', title: 'اساسنامه', levels: ['company'], is_active: true }),
      makeType({
        id: 2,
        code: 'custom',
        title: 'نوع غیرفعال',
        levels: ['company', 'project'],
        is_builtin: false,
        is_active: false,
      }),
      makeType({ code: 'project_only', title: 'مجوز پروژه', levels: ['project'], is_active: true }),
    ];

    expect(typesForLevel(types, 'company').map((t) => t.title)).toEqual(['اساسنامه']);
    expect(typesForLevel(types, 'company', true).map((t) => t.title)).toEqual([
      'اساسنامه',
      'نوع غیرفعال',
    ]);
    expect(typesForLevel(types, 'section')).toEqual([]);
  });

  it('typesForLevel orders built-in types first and company types second while preserving group order', () => {
    const types: ArchiveDocumentType[] = [
      makeType({ id: 10, code: 'custom', title: 'سفارشی اول', levels: ['project'], is_builtin: false }),
      makeType({ code: 'b1', title: 'پایه اول', levels: ['company', 'project'], is_builtin: true }),
      makeType({ id: 11, code: 'custom', title: 'سفارشی دوم', levels: ['project'], is_builtin: false }),
      makeType({ code: 'b2', title: 'پایه دوم', levels: ['project'], is_builtin: true }),
    ];

    const ordered = typesForLevel(types, 'project');
    expect(ordered.map((t) => t.title)).toEqual([
      'پایه اول',
      'پایه دوم',
      'سفارشی اول',
      'سفارشی دوم',
    ]);
  });

  it('findSimilarTypes returns exact match by normalized key and excludes exact from similar', () => {
    const first = makeType({ id: 1, code: 'custom', title: 'صورت\u200Cوضعیت', is_builtin: false });
    const broader = makeType({ id: 2, code: 'custom', title: 'صورت وضعیت موقت', is_builtin: false });
    const unrelated = makeType({ code: 'statute', title: 'اساسنامه' });

    const result = findSimilarTypes([first, broader, unrelated], 'صورت وضعیت');

    expect(result.exact).toBe(first);
    expect(result.similar).toEqual([broader]);
  });

  it('findSimilarTypes matches bidirectional containment when shorter key >= 3 chars and ignores shorter keys', () => {
    const shortType = makeType({ id: 1, code: 'custom', title: 'اب', is_builtin: false });
    const contract = makeType({ id: 2, code: 'custom', title: 'قرارداد', is_builtin: false });
    const subContract = makeType({ id: 3, code: 'custom', title: 'قرارداد پیمانکاری', is_builtin: false });

    const tooShort = findSimilarTypes([shortType, contract, subContract], 'قر');
    expect(tooShort).toEqual({ exact: null, similar: [] });

    const queryContainedInCandidate = findSimilarTypes([shortType, contract, subContract], 'پیمانکاری');
    expect(queryContainedInCandidate.exact).toBeNull();
    expect(queryContainedInCandidate.similar).toEqual([subContract]);

    const candidateContainedInQuery = findSimilarTypes([shortType, contract], 'قرارداد جدید');
    expect(candidateContainedInQuery.exact).toBeNull();
    expect(candidateContainedInQuery.similar).toEqual([contract]);
  });

  it('findSimilarTypes returns empty result for empty or whitespace-only titles', () => {
    const types = [makeType({ title: 'اساسنامه' })];

    expect(findSimilarTypes(types, '')).toEqual({ exact: null, similar: [] });
    expect(findSimilarTypes(types, '   \t\n ')).toEqual({ exact: null, similar: [] });
  });

  it('archiveTypeKey and parseArchiveTypeKey round-trip built-in and company types', () => {
    const builtin = makeType({ id: null, code: 'statute', is_builtin: true });
    const custom = makeType({ id: 7, code: 'custom', is_builtin: false });

    const builtinKey = archiveTypeKey(builtin);
    expect(builtinKey).toBe('statute');
    expect(parseArchiveTypeKey(builtinKey)).toEqual({
      document_type: 'statute',
      custom_type: null,
    });

    const customKey = archiveTypeKey(custom);
    expect(customKey).toBe('custom:7');
    expect(parseArchiveTypeKey(customKey)).toEqual({
      document_type: 'custom',
      custom_type: 7,
    });
  });
});
