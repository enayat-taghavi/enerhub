import { ArchiveDocumentType, ArchiveLevel } from './company-archive.model';

/** بخش مجوز شرکت که بایگانی مدارک را باز می‌کند (personnel/company_access.py) */
export const ARCHIVE_PERMISSION_SECTION = 'docs_archive';

/**
 * Normalizes a document type title for duplicate detection, matching the backend rule:
 * 1) Arabic yeh (U+064A) and alef maksura (U+0649) -> Persian yeh (U+06CC)
 * 2) Arabic kaf (U+0643) -> Persian keheh (U+06A9)
 * 3) Strip whitespace, ZWNJ/ZWJ/LRM/RLM (U+200C/D/E/F), and tatweel (U+0640)
 * 4) Lower-case
 */
export function archiveTitleKey(title: string): string {
  return (title ?? '')
    .replace(/[\u064A\u0649]/g, '\u06CC')
    .replace(/\u0643/g, '\u06A9')
    .replace(/[\s\u200C\u200D\u200E\u200F\u0640]+/g, '')
    .toLowerCase();
}

/**
 * Returns document types applicable to the given archive level, active-only by default,
 * ordered with built-in types first and company types second while preserving each group's order.
 */
export function typesForLevel(
  types: ArchiveDocumentType[],
  level: ArchiveLevel,
  includeInactive = false,
): ArchiveDocumentType[] {
  const matching = types.filter(
    (type) => type.levels.includes(level) && (includeInactive || type.is_active),
  );
  const builtin = matching.filter((type) => type.is_builtin);
  const company = matching.filter((type) => !type.is_builtin);
  return [...builtin, ...company];
}

/**
 * Finds exact and substring-similar document types by normalized title key.
 * Empty or whitespace-only titles return no matches.
 */
export function findSimilarTypes(
  types: ArchiveDocumentType[],
  title: string,
): { exact: ArchiveDocumentType | null; similar: ArchiveDocumentType[] } {
  if (!title || !title.trim()) {
    return { exact: null, similar: [] };
  }

  const queryKey = archiveTitleKey(title);
  if (!queryKey) {
    return { exact: null, similar: [] };
  }

  const exact = types.find((type) => archiveTitleKey(type.title) === queryKey) ?? null;

  const similar = types.filter((type) => {
    if (type === exact) {
      return false;
    }
    const candidateKey = archiveTitleKey(type.title);
    const shorterLength = Math.min(queryKey.length, candidateKey.length);
    if (shorterLength < 3) {
      return false;
    }
    return candidateKey.includes(queryKey) || queryKey.includes(candidateKey);
  });

  return { exact, similar };
}

/**
 * Encodes an archive document type into a unique selection key.
 */
export function archiveTypeKey(type: ArchiveDocumentType): string {
  return type.is_builtin ? type.code : `custom:${type.id}`;
}

/**
 * Decodes a type selection key back into API document_type and custom_type fields.
 */
export function parseArchiveTypeKey(key: string): {
  document_type: string;
  custom_type: number | null;
} {
  const customMatch = /^custom:(\d+)$/.exec(key);
  if (customMatch) {
    return {
      document_type: 'custom',
      custom_type: Number(customMatch[1]),
    };
  }
  return {
    document_type: key,
    custom_type: null,
  };
}
