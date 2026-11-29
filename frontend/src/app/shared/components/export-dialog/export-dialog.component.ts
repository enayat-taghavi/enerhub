import {
  Component,
  EventEmitter,
  HostListener,
  Input,
  OnChanges,
  Output,
  SimpleChanges,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { BodyPortalDirective } from '../../directives/body-portal.directive';
import { SvgIconDirective } from '../../icons/svg-icon.directive';
import {
  ExportColumnDef,
  ExportColumnScope,
  ExportDataScope,
  ExportFileFormat,
  ExportRequestPayload,
} from './export-dialog.types';

@Component({
  selector: 'app-export-dialog',
  hostDirectives: [BodyPortalDirective],
  standalone: true,
  imports: [CommonModule, SvgIconDirective],
  templateUrl: './export-dialog.component.html',
})
export class ExportDialogComponent implements OnChanges {
  @Input() isOpen = false;
  @Input() title = 'دریافت خروجی اکسل';
  @Input() exportColumns: ExportColumnDef[] = [];
  @Input() visibleColumnKeys: string[] = [];
  @Input() selectedCount = 0;
  @Input() hasFilters = false;
  @Input() showLines = false;
  @Input() isExporting = false;

  @Output() exportRequested = new EventEmitter<ExportRequestPayload>();
  @Output() closed = new EventEmitter<void>();

  dataScope: ExportDataScope = 'all';
  columnScope: ExportColumnScope = 'all';
  fileFormat: ExportFileFormat = 'xlsx';
  customColumns = new Set<string>();
  includeLines = true;

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['isOpen'] && this.isOpen) {
      this.resetState();
    }
  }

  resetState(): void {
    this.dataScope = this.selectedCount > 0 ? 'selected' : (this.hasFilters ? 'filtered' : 'all');
    this.columnScope = 'all';
    this.fileFormat = 'xlsx';
    this.includeLines = true;
    this.customColumns.clear();
    for (const col of this.exportColumns) {
      this.customColumns.add(col.key);
    }
  }

  onFileFormatChange(format: ExportFileFormat): void {
    this.fileFormat = format;
  }

  onDataScopeChange(scope: ExportDataScope): void {
    this.dataScope = scope;
  }

  onColumnScopeChange(scope: ExportColumnScope): void {
    this.columnScope = scope;
    if (scope === 'custom' && this.customColumns.size === 0) {
      this.selectAllColumns();
    }
  }

  toggleColumn(key: string): void {
    if (this.customColumns.has(key)) {
      this.customColumns.delete(key);
    } else {
      this.customColumns.add(key);
    }
  }

  isColumnSelected(key: string): boolean {
    return this.customColumns.has(key);
  }

  selectAllColumns(): void {
    for (const col of this.exportColumns) {
      this.customColumns.add(col.key);
    }
  }

  deselectAllColumns(): void {
    this.customColumns.clear();
  }

  resolveColumnsList(): string[] {
    if (this.columnScope === 'custom') {
      return Array.from(this.customColumns);
    }
    if (this.columnScope === 'visible') {
      const visibleSet = new Set(this.visibleColumnKeys);
      const matched = this.exportColumns
        .filter((c) => visibleSet.has(c.key) || (c.group && visibleSet.has(c.group)))
        .map((c) => c.key);
      return matched.length > 0 ? matched : this.exportColumns.map((c) => c.key);
    }
    return this.exportColumns.map((c) => c.key);
  }

  get submitButtonLabel(): string {
    return this.fileFormat === 'csv' ? 'دریافت CSV' : 'دریافت اکسل';
  }

  get isSubmitDisabled(): boolean {
    if (this.isExporting) return true;
    if (this.dataScope === 'selected' && this.selectedCount === 0) return true;
    if (this.columnScope === 'custom' && this.customColumns.size === 0) return true;
    return false;
  }

  submit(): void {
    if (this.isSubmitDisabled) return;
    const payload: ExportRequestPayload = {
      data_scope: this.dataScope,
      columns_scope: this.columnScope,
      columns_list: this.resolveColumnsList(),
      include_lines: this.showLines ? this.includeLines : true,
      file_format: this.fileFormat,
    };
    this.exportRequested.emit(payload);
  }

  close(): void {
    if (this.isExporting) return;
    this.closed.emit();
  }

  @HostListener('document:keydown.escape')
  onEscape(): void {
    if (this.isOpen && !this.isExporting) {
      this.close();
    }
  }
}
