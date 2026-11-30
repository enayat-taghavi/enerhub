export type ArchiveLevel = 'company' | 'project' | 'section';

export type ArchiveLevelFilter = ArchiveLevel | 'all';

export type ArchiveTypeScope = 'company' | 'project' | 'all';

export type ArchiveExpiryStatus = 'permanent' | 'expired' | 'expiring_soon' | 'valid';

export interface ArchiveDocument {
  id: number;
  company: number;
  company_name: string;
  project: number | null;
  project_name: string | null;
  section: number | null;
  section_name: string | null;
  level: ArchiveLevel;
  document_type: string;
  custom_type: number | null;
  document_type_display: string;
  doc_number: string;
  title: string;
  file: string;
  file_url: string | null;
  file_size: number;
  issue_date: string | null;
  expiry_date: string | null;
  expiry_status: ArchiveExpiryStatus;
  days_until_expiry: number | null;
  is_confidential: boolean;
  version: number;
  is_superseded: boolean;
  previous_version: number | null;
  description: string | null;
  uploaded_by: number | null;
  uploaded_by_name: string | null;
  deleted_at: string | null;
  deleted_by_name: string | null;
  created_at: string;
  updated_at: string;
  _offlinePending?: boolean;
}

export interface ArchiveDocumentType {
  id: number | null;
  code: string;
  title: string;
  levels: ArchiveLevel[];
  has_expiry: boolean;
  is_builtin: boolean;
  is_active: boolean;
}

export interface ArchiveListParams {
  company_id: number;
  level?: ArchiveLevelFilter;
  project_id?: number | null;
  section_id?: number | null;
  document_type?: string;
  custom_type_id?: number | null;
  expiry?: 'expired' | 'expiring_soon' | '';
  /** true: همراه نسخه‌های منسوخ؛ 'only': فقط نسخه‌های منسوخ (زیرتب «نسخه‌های قبلی») */
  include_superseded?: boolean | 'only';
  deleted?: boolean;
  search?: string;
  ordering?: string;
  page?: number;
  page_size?: number;
}

export interface ArchivePage {
  count: number;
  next: string | null;
  previous: string | null;
  results: ArchiveDocument[];
}

export interface ArchiveDocumentInput {
  company: number;
  document_type: string;
  title: string;
  file: File;
  project?: number | null;
  section?: number | null;
  custom_type?: number | null;
  doc_number?: string;
  issue_date?: string | null;
  expiry_date?: string | null;
  is_confidential?: boolean;
  description?: string;
}

export type ArchiveDocumentPatch = Partial<Omit<ArchiveDocumentInput, 'company'>>;

export interface ArchiveNewVersionInput {
  file: File;
  issue_date?: string | null;
  expiry_date?: string | null;
  description?: string;
}

export interface ArchiveTypeInput {
  company: number;
  title: string;
  level_scope: ArchiveTypeScope;
  has_expiry: boolean;
}

export interface ArchiveTypePatch {
  title?: string;
  is_active?: boolean;
  has_expiry?: boolean;
}

export interface ArchiveTypeConflict {
  error: string;
  existing: ArchiveDocumentType;
}
