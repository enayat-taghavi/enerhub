export type CompanyDocumentType =
  | 'statute'
  | 'establishment_gazette'
  | 'changes_gazette'
  | 'auditors_gazette'
  | 'capital_gazette'
  | 'vat_certificate'
  | 'tax_clearance'
  | 'commercial_card'
  | 'contractor_qualification'
  | 'labor_safety_certificate'
  | 'operating_license'
  | 'lease_contract'
  | 'master_agreement'
  | 'other';

export interface CompanyDocument {
  id: number;
  company: number;
  company_name?: string;
  document_type: CompanyDocumentType;
  document_type_display?: string;
  title: string;
  file: string;
  file_url?: string;
  file_size: number;
  issue_date?: string | null;
  expiry_date?: string | null;
  expiry_status?: 'permanent' | 'expired' | 'expiring_soon' | 'valid';
  days_until_expiry?: number | null;
  is_confidential: boolean;
  version?: number;
  is_superseded?: boolean;
  description?: string | null;
  uploaded_by?: number | null;
  uploaded_by_name?: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface ExpiringDocumentsResponse {
  count: number;
  results: CompanyDocument[];
}

export type CompanyBoardMemberRole =
  | 'chairman'
  | 'vice_chairman'
  | 'board_member'
  | 'managing_director'
  | 'managing_director_and_member'
  | 'main_inspector'
  | 'alternate_inspector'
  | 'secretary'
  | 'other';

export type CompanyBoardMemberType = 'real' | 'legal_rep';

export interface CompanyBoardMember {
  id?: number;
  company: number;
  company_name?: string;
  first_name: string;
  last_name: string;
  national_code: string;
  member_type: CompanyBoardMemberType;
  member_type_display?: string;
  represented_legal_name?: string | null;
  role: CompanyBoardMemberRole;
  role_display?: string;
  has_signature_right: boolean;
  signature_scope?: string | null;
  term_start?: string | null;
  term_expiry?: string | null;
  attached_id_doc?: File | string | null;
  attached_appointment_doc?: File | string | null;
  attached_id_doc_url?: string | null;
  attached_appointment_doc_url?: string | null;
  is_active?: boolean;
  created_at?: string;
  updated_at?: string;
}

export interface Company {
  id: number;
  code: string;
  name: string;
  company_type?: string;
  national_id?: string | null;
  economic_code?: string | null;
  registration_number?: string | null;
  registration_date?: string | null;
  registered_capital?: number | null;
  shares_count?: number | null;
  share_nominal_value?: number | null;
  fiscal_year_start_month?: number;
  phone?: string | null;
  address?: string | null;
  postal_code?: string | null;
  ceo_name?: string | null;
  board_chairman?: string | null;
  board_vice_chairman?: string | null;
  main_inspector?: string | null;
  alternate_inspector?: string | null;
  authorized_signers?: string | null;
  board_term_expiry?: string | null;
  articles_of_association?: string | null;
  latest_gazette?: string | null;
  logo?: string | null;
  is_active: boolean;
  /** کد ماژول‌های نصب‌شده‌ای که برای این شرکت روشن‌اند (نصب‌شده‌ها منهای `disabled_modules`) */
  enabled_modules?: string[];
  /** کد ماژول‌هایی که مدیر کل برای این شرکت خاموش کرده است (فقط برای اعضا و مدیر کل فرستاده می‌شود) */
  disabled_modules?: string[];
  projects_count?: number;
  documents_count?: number;
  documents_health_status?: 'valid' | 'expiring_soon' | 'expired' | 'no_documents';
  bank_accounts?: CompanyBankAccount[];
  board_members?: CompanyBoardMember[];
  is_member?: boolean;
  membership_sources?: string[];
  section_levels?: CompanySectionLevels;
  created_at?: string;
  updated_at?: string;
}

/**
 * آیا ماژول با کد `code` برای این شرکت روشن است؟ بی‌شرکت، یا پاسخ قدیمی (کش آفلاین) که فهرست ندارد: روشن.
 */
export function companyHasModule(company: Pick<Company, 'enabled_modules'> | null | undefined, code: string): boolean {
  if (!company || !Array.isArray(company.enabled_modules)) return true;
  return company.enabled_modules.includes(code);
}

export interface CompanyBankAccount {
  id?: number;
  company: number;
  company_name?: string;
  bank_name: string;
  account_number?: string | null;
  sheba_number: string;
  account_title?: string | null;
  is_primary: boolean;
  is_active: boolean;
  /** موجودی اولیه به ریال (رشتهٔ دهدهی)؛ null یعنی پوشیده برای کاربر بی دید «بانک» */
  opening_balance?: string | null;
  /** تاریخ موجودی اولیه `YYYY/MM/DD`؛ null یعنی پوشیده یا «ثبت نشده» (حساب قدیمی) */
  opening_balance_date?: string | null;
  /** آدرس سایت اینترنت‌بانک (فقط https)؛ خالی یعنی ثبت نشده */
  internet_bank_url?: string;
  /** حساب گردش دارد (فقط‌خواندنی) */
  has_movements?: boolean;
  /** هشدارهای ناسازگاری شبا، حساب، کارت و استعلام (فقط‌خواندنی، از سرور) */
  mismatch_warnings?: string[];
  created_at?: string;
  updated_at?: string;
}

export interface CompanyBankOpeningBalancePayload {
  opening_balance: string;
  opening_balance_date: string;
  reason?: string;
}

export interface CompanyBankOpeningHistoryEntry {
  id: number;
  old_amount: string | null;
  old_date: string | null;
  new_amount: string | null;
  new_date: string | null;
  reason: string;
  had_movements: boolean;
  changed_by_name: string | null;
  changed_at: string;
  changed_at_shamsi?: string | null;
}

export interface UserAvailableCompaniesResponse {
  companies: Company[];
  is_superuser: boolean;
  count: number;
}

export interface UserCompanyAccess {
  id?: number;
  user: number;
  username?: string;
  user_full_name?: string | null;
  company: number;
  company_name?: string;
  company_code?: string;
  /** سطح هر بخش شرکت (طرح مجوزهای بخش‌به‌بخش) */
  section_levels?: CompanySectionLevels;
  role_in_company?: string | null;
  is_default: boolean;
  created_at?: string;
}

export interface CompanyFiscalPeriod {
  id?: number;
  company: number;
  company_name?: string;
  fiscal_year: string;
  title: string;
  start_date: string;
  end_date: string;
  status: 'open' | 'closed';
  status_display?: string;
  /** برابر status === 'closed'؛ سند این دوره ثبت، ویرایش یا حذف نمی‌شود (۳.۲) */
  is_locked?: boolean;
  is_active: boolean;
  closed_at?: string | null;
  closed_by?: number | null;
  closed_by_name?: string | null;
  notes?: string | null;
  created_at?: string;
  updated_at?: string;
}


export type SectionLevel = 'none' | 'read' | 'write';
export type CompanySectionLevels = Record<string, SectionLevel>;

export interface CompanyPermissionSection {
  key: string;
  label_fa: string;
  order: number;
  kind: 'levels' | 'action';
  sensitive: boolean;
  studio: string | null;
}

export interface CompanyPermissionSpec {
  levels: SectionLevel[];
  templates: { key: string; label_fa: string; levels: CompanySectionLevels }[];
  sections: CompanyPermissionSection[];
  /** فیلد مدل شرکت ← کلید بخش (فیلد بی‌نگاشت فقط برای مدیر کل) */
  fields?: Record<string, string>;
}

export interface CompanyMember {
  user_id: number;
  username: string;
  user_full_name: string;
  sources: string[];
}

// ─── ساختار سازمانی زیر شرکت (شرکت ← پروژه ← بخش) و انتساب کاربر به بخش (/api/org/) ───

export interface OrgProject {
  id?: number;
  company?: number | null;
  company_name?: string;
  company_code?: string;
  code: string;
  name: string;
  /** نام کوتاه در شرح بابت بانکی (حداکثر ۱۰ حرف)؛ خالی = نام کامل */
  bank_short_name?: string;
  description?: string;
  is_active: boolean;
  sections_count?: number;
  created_at?: string;
  updated_at?: string;
  /** ردیف وصله‌شدهٔ محلی که تغییرش هنوز در صف آفلاین است */
  _offlinePending?: boolean;
}

export interface OrgProjectSection {
  id?: number;
  project: number;
  project_id?: number;
  project_name?: string;
  project_code?: string;
  company_id?: number;
  company_name?: string;
  code: string;
  name: string;
  is_active: boolean;
  created_at?: string;
  updated_at?: string;
  /** ردیف وصله‌شدهٔ محلی که تغییرش هنوز در صف آفلاین است */
  _offlinePending?: boolean;
}

/** سطح انتساب: شرکت، پروژه یا بخش */
export type OrgAssignmentLevel = 'company' | 'project' | 'section';

/** سطح یک ردیف انتساب؛ پاسخ قدیمی بی `level` از روی فیلدهای مقصد تشخیص داده می‌شود */
export function assignmentLevel(a: Pick<OrgSectionAssignment, 'level' | 'section' | 'project' | 'company'>): OrgAssignmentLevel {
  if (a.level) return a.level;
  if (a.section) return 'section';
  if (a.project) return 'project';
  return a.company ? 'company' : 'section';
}

/** نقش انتساب را ماژول‌های نصب‌شده اعلام می‌کنند (companies.sectionRoles)؛ هسته نقش‌ها را نمی‌شناسد */
export interface OrgSectionAssignment {
  id?: number;
  user: number;
  username?: string;
  user_full_name?: string;
  /**
   * انتساب سه‌سطحی (ت۳ طرح ۲.۱): دقیقاً یکی از company، project و section پر است.
   * انتساب سطح شرکت برای همهٔ بخش‌های آن شرکت و انتساب سطح پروژه برای همهٔ بخش‌های آن پروژه معتبر است.
   */
  section: number | null;
  project?: number | null;
  company?: number | null;
  level?: OrgAssignmentLevel;
  /** شرکت مقصد در هر سه سطح */
  target_company_id?: number | null;
  company_name?: string | null;
  /** برای سطح شرکت و پروژه null */
  section_name?: string | null;
  section_code?: string | null;
  /** پروژهٔ مقصد (برای سطح شرکت null) */
  project_id?: number | null;
  project_name?: string | null;
  role: string;
  role_display?: string;
  is_active: boolean;
  created_at?: string;
  updated_at?: string;
  /** ردیف وصله‌شدهٔ محلی که تغییرش هنوز در صف آفلاین است */
  _offlinePending?: boolean;
}

/** فقط https با میزبان؛ همان قاعدهٔ سرور (validate_internet_bank_url) */
export function isSafeBankUrl(url: string | null | undefined): boolean {
  const value = (url || '').trim();
  if (!value || /\s/.test(value)) return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' && !!parsed.hostname;
  } catch {
    return false;
  }
}

/** نشانی امن برای پیوند بیرونی (سایت بانک یا سایت پرداخت طرف‌حساب)؛ ناامن = null */
export function safeExternalUrl(url: string | null | undefined): string | null {
  const value = (url || '').trim();
  return isSafeBankUrl(value) ? value : null;
}
