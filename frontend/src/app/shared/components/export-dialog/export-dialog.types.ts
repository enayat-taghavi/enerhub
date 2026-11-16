export interface ExportColumnDef {
  key: string;
  label: string;
  group?: string;
}

export type ExportDataScope = 'all' | 'filtered' | 'selected';
export type ExportColumnScope = 'all' | 'visible' | 'custom';
export type ExportFileFormat = 'xlsx' | 'csv';

export interface ExportRequestPayload {
  data_scope: ExportDataScope;
  columns_scope: ExportColumnScope;
  columns_list: string[];
  selected_ids?: number[];
  include_lines: boolean;
  /** نبودِ آن یعنی اکسل (پیش‌فرض سرور) */
  file_format?: ExportFileFormat;
}
