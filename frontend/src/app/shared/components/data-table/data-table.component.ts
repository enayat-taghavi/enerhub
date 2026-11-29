import {
  Component,
  Input,
  Output,
  EventEmitter,
  ContentChildren,
  QueryList,
  TemplateRef,
  Directive,
  ContentChild,
  OnInit,
  OnChanges,
  SimpleChanges,
  AfterContentInit,
  OnDestroy,
  HostListener,
  ViewChild,
  ViewChildren,
  ElementRef,
  AfterViewInit,
  ChangeDetectorRef,
  Injector,
  inject,
  signal
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule, ReactiveFormsModule, FormControl } from '@angular/forms';
import { Subject, Subscription } from 'rxjs';
import { debounceTime, distinctUntilChanged } from 'rxjs/operators';

import { DateInputComponent } from '../date-input/date-input.component';
import { TableViewApiService, TableViewState } from '../../../core/api/table-view-api.service';
import { gregorianToJalali, toGregorianDay } from '../../../core/utils/date-utils';
import { OfflinePendingBadgeComponent } from '../offline-pending-badge/offline-pending-badge.component';
import { SvgIconDirective } from '../../icons/svg-icon.directive';
import { ActionButtonComponent } from '../action-button/action-button.component';
import { RowActionsComponent, RowActionsLayout } from '../row-actions/row-actions.component';
import { DraftRestoredBarComponent } from '../draft-restored-bar/draft-restored-bar.component';
import { FormDraft } from '../../../core/utils/form-draft';
import { AuthService } from '../../../core/auth/auth.service';
import {
  liveTableViewCount,
  readTableViewState,
  registerLiveTableView,
  removeTableViewState,
  tableViewStateKey,
  writeTableViewState,
  TableViewState as RememberedViewState,
} from '../../../core/utils/table-view-memory';

// ══════════════════════════════════════════════════
//  Column Definition Directive
// ══════════════════════════════════════════════════

@Directive({
  selector: '[appTableCol]',
  standalone: true,
})
export class TableColumnDirective {
  @Input('appTableCol') key = '';
  @Input() label = '';
  @Input() sortable = true;
  @Input() filterable = true;
  @Input() width = '';
  @Input() filterType: 'text' | 'checkbox' | 'checkbox_text' | 'date' | 'range' | 'number' | 'date_range' = 'text';
  @Input() filterMinKey = '';
  @Input() filterMaxKey = '';
  @Input() dateRangeValue: 'iso' | 'shamsi' = 'iso';
  /** جهت نخستین کلیک مرتب‌سازی روی این ستون (پیش‌فرض صعودی، مثل قبل). */
  @Input() firstSortDirection: 'asc' | 'desc' = 'asc';
  /** چینش سرستون (پیش‌فرض راست‌چین مثل قبل؛ 'center' برای وسط‌چین، 'end' برای چپ‌چین مثل ستون مبلغ). */
  @Input() align: 'start' | 'center' | 'end' = 'start';
  /** قالب دلخواه سرستون به‌جای متن label (مثلاً تیک «انتخاب همه» با منطق خود صفحه). */
  @Input() headTemplate: TemplateRef<unknown> | null = null;

  private readonly _filterOptions = signal<{label: string, value: string}[]>([]);
  @Input()
  get filterOptions(): {label: string, value: string}[] {
    return this._filterOptions();
  }
  set filterOptions(value: {label: string, value: string}[] | null | undefined) {
    this._filterOptions.set(value ?? []);
  }
  
  // Inline editing properties
  @Input() editable = false;
  @Input() inputType = 'text';
  private readonly _footer = signal<string | number | null>(null);
  @Input()
  get footer(): string | number | null {
    return this._footer();
  }
  set footer(value: string | number | null) {
    this._footer.set(value);
  }

  constructor(public template: TemplateRef<unknown>) {}
}

// ══════════════════════════════════════════════════
//  DataTable Component
// ══════════════════════════════════════════════════

export interface SortState {
  key: string | null;
  direction: 'asc' | 'desc';
}

export interface PageEvent {
  page: number;
  pageSize: number;
}

/** یک گروه از ردیف‌های صفحه (ورودی `groupBy`). */
export interface DataTableGroup {
  key: string | number | null;
  rows: any[];
  count: number;
}

/**
 * گروه‌بندی ردیف‌ها به ترتیب نخستین ظهور کلید (یا `order`، پایدار)؛ درون هر گروه ترتیب حفظ می‌شود.
 * همان منطق ورودی `groupBy` جدول؛ صفحه‌ها برای کارت‌های موبایل هم از همین استفاده می‌کنند.
 */
export function groupTableRows<T>(
  data: readonly T[],
  groupBy: (row: T) => string | number | null | undefined,
  order: ((a: string | number | null, b: string | number | null) => number) | null = null,
): { key: string | number | null; rows: T[]; count: number }[] {
  const groups = new Map<string | number | null, T[]>();
  for (const row of data) {
    const raw = groupBy(row);
    const key = raw === undefined ? null : raw;
    const list = groups.get(key);
    if (list) list.push(row); else groups.set(key, [row]);
  }
  let keys = [...groups.keys()];
  if (order) {
    keys = keys.map((k, i) => ({ k, i })).sort((a, b) => order(a.k, b.k) || a.i - b.i).map(x => x.k);
  }
  return keys.map(key => {
    const rows = groups.get(key)!;
    return { key, rows, count: rows.length };
  });
}

/**
 * نوار کنار ردیف (سمت آغاز در راست‌به‌چپ) و زمینهٔ کم‌رنگ گروه؛ سرگروه همان رنگ پررنگ‌تر را دارد.
 * جدول‌های سادهٔ صفحه‌ها (بی app-data-table) هم برای همان شکل گروه از همین دو می‌خوانند.
 */
export const DATA_TABLE_GROUP_ROW_CLASS = 'bg-indigo-50/80 shadow-[inset_-4px_0_0_0_theme(colors.indigo.400)]';
export const DATA_TABLE_GROUP_HEADER_CLASS = 'bg-indigo-100 shadow-[inset_-4px_0_0_0_theme(colors.indigo.400)]';

export interface ActiveFilterChip {
  id: string;
  key: string;
  label: string;
  valueLabel: string;
  clearKeys: string[];
  clearValue?: string;
}

@Component({
  selector: 'app-data-table',
  standalone: true,
  imports: [CommonModule, FormsModule, ReactiveFormsModule, DateInputComponent, OfflinePendingBadgeComponent, SvgIconDirective, ActionButtonComponent, RowActionsComponent, DraftRestoredBarComponent],
  templateUrl: './data-table.component.html',
  // ستون‌های دکمه‌های ردیف در همهٔ ردیف‌های همین جدول هم‌عرض‌اند (app-row-actions)
  viewProviders: [RowActionsLayout],
})
export class DataTableComponent implements OnInit, OnChanges, AfterContentInit, OnDestroy, AfterViewInit {
  @Input() data: any[] = [];
  @Input() totalCount = 0;
  @Input() pageSize = 20;
  @Input() currentPage = 1;
  @Input() itemLabel = 'مورد';
  @Input() emptyMessage = 'موردی یافت نشد';
  @Input() selectable = false;
  @Input() showRowNumber = false;
  @Input() indexOffset: number | null = null;
  @Input() showHeader = true;
  @Input() alwaysShowHeader = false;
  @Input() showRecordCount = true;
  @Input() showFilters = true;
  @Input() showPagination = true;
  @Input() showClearFilters = true;
  /** نوار «فیلترهای فعال» (اختیاری)؛ پیش‌فرض خاموش تا صفحه‌های فعلی بدون تغییر بمانند. */
  @Input() showFilterChips = false;
  /** کادر جستجوی کلی نوار بالا (متنش مخصوص انبار است؛ صفحه‌هایی که جستجوی خودشان را دارند خاموشش می‌کنند). */
  @Input() showGlobalSearch = true;
  /** قاب خود جدول (حاشیه، گردی و سایه)؛ صفحه‌ای که جدول را درون کارت خودش می‌گذارد خاموشش می‌کند. */
  @Input() framed = true;
  /** ردیف با Tab فوکوس می‌گیرد و Enter همان rowClick را می‌فرستد (برای صفحه‌هایی که کل ردیف بازکنندهٔ جزئیات است). */
  @Input() rowKeyboard = false;
  /** بازهٔ زوم و گام آن (پیش‌فرض‌ها همان رفتار قبلی‌اند). */
  @Input() zoomMin = 0.5;
  @Input() zoomMax = 2.0;
  @Input() zoomStep = 0.1;
  /** اگر false باشد، زوم جزو «نمای سفارشی» نیست و `resetView()` آن را برنمی‌گرداند. */
  @Input() resetIncludesZoom = true;
  /** ستون‌هایی که با برداشتن تیک «همه» پنهان نمی‌شوند (پیش‌فرض: هیچ). */
  @Input() minVisibleColumns: string[] = [];
  @Input() showColumnToggle = false;
  @Input() hasActions = false;
  @Input() stickyActions = false;
  @Input() errorMessage: string | null = null;
  @Input() isOffline = false;
  @Input() trackByKey = 'id';
  @Input() selectedIds: Set<any> = new Set();
  @Input() selectionMode: 'none' | 'page' | 'all' = 'none';  @Input() visibleColumns: string[] | null = null; // If null, all columns are visible
  @Input() filters: Record<string, string> = {};
  @Input() isLoading = false;
  @Input() globalSearch: string = '';
  @Input() tableHeightClass: string = 'max-h-[60vh]';
  @Input() rowClass: (row: any) => string = () => '';
  @Input() multiExpand = false;
  @Input() footerLabel = 'جمع کل';
  @Input() storageKey = '';
  @Input() highlightKeys: ReadonlySet<any> | null = null;
  /**
   * گروه‌بندی اختیاری ردیف‌های همین صفحه (پیش‌فرض خاموش و بدون تغییر DOM)؛ بالای هر گروه
   * یک ردیف سرگروه با قالب `#groupHeader` (یا خود کلید) می‌آید. شمارهٔ ردیف فقط ردیف‌های داده را می‌شمارد.
   */
  @Input() groupBy: ((row: any) => string | number | null) | null = null;
  /** ترتیب دلخواه گروه‌ها (پیش‌فرض: ترتیب نخستین ظهور). */
  @Input() groupOrder: ((a: string | number | null, b: string | number | null) => number) | null = null;
  /** کدام گروه ردیف سرگروه بگیرد (پیش‌فرض: همه)؛ مثلاً دستورهای تکی بی سرگروه کنار گروه‌ها */
  @Input() groupHeaderWhen: ((key: string | number | null) => boolean) | null = null;
  /**
   * سرگروه دکمهٔ باز / بسته می‌گیرد و گروه‌ها پیش‌فرض بسته‌اند (فقط سرگروه دیده می‌شود)؛ سرگروه و
   * ردیف‌های گروه نوار رنگی کنار ردیف و زمینهٔ کم‌رنگ هم‌رنگ می‌گیرند. پیش‌فرض خاموش (رفتار قبلی).
   */
  @Input() groupCollapsible = false;

  @Output() retry = new EventEmitter<void>();
  @Output() rowExpandedChange = new EventEmitter<{ row: any; expanded: boolean }>();

  @ContentChild('rowActions') rowActionsTpl?: TemplateRef<any>;
  @ContentChild('rowExtra') rowExtraTpl?: TemplateRef<any>;
  @ContentChild('mobileCard') mobileCardTpl?: TemplateRef<any>;
  @ContentChild('rowDetail') rowDetailTpl?: TemplateRef<any>;
  /** «بیشتر» کارت موبایل: بخش‌های غیرحیاتی ردیف؛ هر ردیف دکمهٔ خودش و فهرست «باز کردن/بستن همه» دارد */
  @ContentChild('mobileMore') mobileMoreTpl?: TemplateRef<any>;
  @ContentChild('groupHeader') groupHeaderTpl?: TemplateRef<any>;

  /** حالت سراسری «بیشتر» (با storageKey ماندگار) و ردیف‌هایی که دستی خلاف آن زده شده‌اند */
  mobileMoreAll = false;
  private mobileMoreFlipped = new Set<any>();

  private get mobileMoreStorageKey(): string {
    return `dt:${this.storageKey}:mobileMore`;
  }

  isMobileMoreOpen(row: any): boolean {
    return this.mobileMoreAll !== this.mobileMoreFlipped.has(this.getRowKey(row));
  }

  toggleMobileMore(row: any, event?: Event): void {
    event?.stopPropagation();
    const key = this.getRowKey(row);
    if (this.mobileMoreFlipped.has(key)) this.mobileMoreFlipped.delete(key);
    else this.mobileMoreFlipped.add(key);
    this.cdr.markForCheck();
  }

  toggleMobileMoreAll(): void {
    this.mobileMoreAll = !this.mobileMoreAll;
    this.mobileMoreFlipped.clear();
    if (this.storageKey) {
      try {
        if (typeof localStorage !== 'undefined') localStorage.setItem(this.mobileMoreStorageKey, this.mobileMoreAll ? '1' : '0');
      } catch {}
    }
    this.cdr.markForCheck();
  }

  private initMobileMore(): void {
    if (!this.storageKey) return;
    try {
      if (typeof localStorage !== 'undefined') this.mobileMoreAll = localStorage.getItem(this.mobileMoreStorageKey) === '1';
    } catch {}
  }

  expandedKeys = new Set<any>();
  private expandedRowsMap = new Map<any, any>();

  isRowHighlighted(row: any): boolean {
    return !!this.highlightKeys && this.highlightKeys.has(this.getRowKey(row));
  }

  /**
   * `rowClass` متعلق به مصرف‌کننده است، پس بازنویسی نمی‌شود؛ کلاس رکوردهای
   * در صف آفلاین و هایلایت زنده روی خروجی آن سوار می‌شود.
   */
  rowClasses = (row: any, index?: number) => {
    const highlighted = this.isRowHighlighted(row);
    return [
      index !== undefined && this.isGroupedRow(index) ? this.groupRowClass : '',
      this.rowClass(row) || 'hover:bg-indigo-50/30',
      this.rowClick.observed ? 'cursor-pointer hover:bg-indigo-50/40' : '',
      row?._offlinePending && !highlighted ? 'bg-sky-50 ring-1 ring-inset ring-sky-200' : '',
      highlighted ? 'bg-amber-50 ring-1 ring-inset ring-amber-300 transition-colors !bg-amber-50 !ring-amber-300' : '',
    ];
  };

  @Output() rowClick = new EventEmitter<any>();
  /**
   * وضعیت مرتب‌سازی جدول را منتشر می‌کند؛ هنگام بازگشت به نمای پیش‌فرض (`resetView`)
   * مقدار `key` برابر `null` و `direction` برابر `'asc'` ارسال می‌شود.
   */
  @Output() sortChanged = new EventEmitter<SortState>();
  @Output() filterChanged = new EventEmitter<Record<string, string>>();
  @Output() searchChanged = new EventEmitter<string>();
  @Output() pageChanged = new EventEmitter<PageEvent>();
  @Output() selectionChanged = new EventEmitter<Set<any>>();
  @Output() selectionModeChange = new EventEmitter<'none' | 'page' | 'all'>();
  @Output() filtersCleared = new EventEmitter<void>();
  @Output() visibleColumnsChanged = new EventEmitter<string[]>();
  @Output() bulkUpdate = new EventEmitter<any[]>();

  @ContentChildren(TableColumnDirective) columnDefs!: QueryList<TableColumnDirective>;
  @ViewChildren('editInput') editInputs!: QueryList<ElementRef>;

  @Input() sort: SortState = { key: null, direction: 'asc' };
  isColumnToggleOpen = false;
  activeFilterDropdown: string | null = null;
  filterDropdownTop: number | null = null;
  filterDropdownRight: number | null = null;
  showCustomDateRange: boolean = false;
  customDateStart: string = '';
  customDateEnd: string = '';
  customDateStartControl = new FormControl('');
  customDateEndControl = new FormControl('');
  customRangeStart: number | null = null;
  customRangeEnd: number | null = null;

  private filterTimeout: any;
  private searchTimeout: any;
  private dateControlSubs: Subscription[] = [];
  /** متن شمسی نمایش‌داده‌شده برای پیش‌نویس میلادی هر کران (فقط حالت `iso`). */
  private customDateDisplay: { start: string; end: string } = { start: '', end: '' };
  /** مقدار خام بیرونی هر کران تا اگر کاربر آن کران را دست نزد، همان مقدار دوباره اعمال شود. */
  private dateDraftOrigin: { key: string; startRaw: string; startDraft: string; endRaw: string; endDraft: string } | null = null;

  // Zoom feature
  zoomScale: number = 1.0;

  // Drag and drop feature
  draggedColumnIndex = -1;
  dragOverColumnIndex = -1;

  // Inline editing history & state
  editHistory: { row: any; field: string; oldVal: any; newVal: any }[] = [];
  historyIndex = -1;
  pendingChanges = new Set<any>(); 
  editingCell: { row: any; field: string; value?: any } | null = null;
  isConfirming = false;
  isRevertConfirming = false;
  isCancelling = false;
  moveToAfterCommit: { rowDelta: number, colDelta: number } | null = null;
  selectAllOnFocus = false;

  @HostListener('window:keydown', ['$event'])
  handleKeyboardEvent(event: KeyboardEvent) {
    const target = event.target as HTMLElement;
    const isInsideInput = target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);

    if ((event.ctrlKey || event.metaKey) && !event.altKey) {
      if (event.code === 'KeyZ' && !event.shiftKey) {
        event.preventDefault();
        this.undo();
      } else if (event.code === 'KeyY' || (event.code === 'KeyZ' && event.shiftKey)) {
        event.preventDefault();
        this.redo();
      } else if (event.code === 'KeyS') {
        if (this.pendingChanges.size > 0) {
          event.preventDefault();
          this.confirmUpdate();
        }
      } else if (event.code === 'KeyA' && !isInsideInput && this.selectable) {
        event.preventDefault();
        this.selectAllRows(!this.isAllSelected);
      }
    }

    if (event.key === 'Escape') {
      if (this.editingCell) {
        this.cancelEditing();
      } else if (this.isConfirming) {
        this.isConfirming = false;
      } else if (this.isRevertConfirming) {
        this.isRevertConfirming = false;
      } else if (this.isViewManagerOpen) {
        this.isViewManagerOpen = false;
      } else if (this.isColumnToggleOpen) {
        this.isColumnToggleOpen = false;
      } else if (this.activeFilterDropdown) {
        this.closeFilterDropdown();
      }
    }
  }

  selectAllRows(select: boolean = true) {
    if (!this.selectable) return;
    const newSet = new Set(this.selectedIds);
    if (select) {
      this.data.forEach(r => newSet.add(this.getRowKey(r)));
    } else {
      this.data.forEach(r => newSet.delete(this.getRowKey(r)));
    }
    this.selectedIds = newSet;
    this.selectionChanged.emit(newSet);
    this.cdr.detectChanges();
  }

  // ── پیش‌نویس ویرایش درجا ──
  /**
   * ویرایش‌های درجای ثبت‌نشده روی همین دستگاه می‌مانند (فقط جدولِ دارای tableName و ستون ویرایشی).
   * برای همین بستن صفحه یا رفتن به صفحهٔ دیگر چیزی نمی‌پرسد؛ با برگشت، روی ردیف‌ها می‌نشیند.
   * جدول بدون ویرایش درجا پیش‌نویسی نمی‌سازد (null).
   */
  editDraft: FormDraft<Record<string, Record<string, any>>> | null = null;
  /** ویرایش‌های پیش‌نویس که ردیفشان هنوز در داده نیامده (صفحه یا فیلتر دیگر) — کلید ردیف ← فیلد ← مقدار */
  private draftCarry = new Map<string, Record<string, any>>();
  /**
   * ویرایش‌هایی که با bulkUpdate به صفحه سپرده شده و پاسخ سرورشان هنوز نیامده؛ تا bulkUpdateSaved() در پیش‌نویس می‌مانند.
   * میزبانی که این دو را صدا نزند هم چیزی گم نمی‌کند: با برگشت، مقدار برابر با سرور روی ردیف کاری نمی‌کند.
   */
  private awaitingSave: Record<string, Record<string, any>> | null = null;
  private readonly injector = inject(Injector);

  private initEditDraft(): void {
    if (this.editDraft || !this.tableName || !this.columnDefs?.some(c => c.editable)) return;
    let auth: AuthService | null = null;
    try {
      auth = this.injector.get(AuthService, null);
    } catch {
      auth = null;
    }
    if (!auth) return;
    const user = auth.user;
    this.editDraft = new FormDraft<Record<string, Record<string, any>>>({
      form: 'data-table-inline-edit',
      recordId: () => this.tableName,
      userId: () => user()?.id,
      snapshot: () => this.inlineEditSnapshot(),
      apply: v => {
        this.draftCarry = new Map(Object.entries(v || {}).map(([k, f]) => [k, { ...(f || {}) }]));
        this.applyDraftCarry();
      },
      reset: () => {
        this.revertAll();
        this.draftCarry.clear();
        this.editDraft?.start();
        this.cdr.markForCheck();
      },
    });
    this.editDraft.start();
  }

  private draftRowKey(row: any): string | null {
    const key = this.getRowKey(row);
    return typeof key === 'string' || typeof key === 'number' ? String(key) : null;
  }

  /** ویرایش‌های خالص فعلی + ویرایش‌های هنوز ننشسته (پیش‌نویس دستگاه) */
  private inlineEditSnapshot(): Record<string, Record<string, any>> {
    const out = this.pendingEditsSnapshot();
    this.draftCarry.forEach((fields, key) => { out[key] = { ...(out[key] || {}), ...fields }; });
    return out;
  }

  /** ویرایش‌های فرستاده‌شدهٔ بی‌پاسخ + ویرایش‌های خالص فعلی (مقدار تازه‌ای که با مقدار اول فرق دارد) */
  private pendingEditsSnapshot(): Record<string, Record<string, any>> {
    const out: Record<string, Record<string, any>> = {};
    if (this.awaitingSave) Object.entries(this.awaitingSave).forEach(([k, f]) => { out[k] = { ...f }; });
    const original = new Map<any, Map<string, any>>();
    for (let i = 0; i <= this.historyIndex && i < this.editHistory.length; i++) {
      const e = this.editHistory[i];
      let m = original.get(e.row);
      if (!m) { m = new Map(); original.set(e.row, m); }
      if (!m.has(e.field)) m.set(e.field, e.oldVal);
    }
    original.forEach((fields, row) => {
      if (!this.pendingChanges.has(row)) return;
      const key = this.draftRowKey(row);
      if (key === null) return;
      fields.forEach((oldVal, field) => {
        if (row[field] == oldVal) return;
        (out[key] ||= {})[field] = row[field];
      });
    });
    return out;
  }

  /** صفحهٔ میزبان: سرور ذخیرهٔ bulkUpdate را پذیرفت (2xx)؛ فقط آن‌وقت پیش‌نویس ویرایش‌ها پاک می‌شود */
  bulkUpdateSaved(): void {
    this.awaitingSave = null;
    if (!this.editDraft) return;
    if (!this.draftCarry.size && !this.pendingChanges.size) {
      this.editDraft.finish();
      this.editDraft.start();
    } else {
      this.editDraft.touch();
    }
  }

  /** صفحهٔ میزبان: ذخیره نشد؛ ویرایش‌ها در پیش‌نویس می‌مانند و ردیف‌هایشان دوباره «ذخیره‌نشده» می‌شوند */
  bulkUpdateFailed(): void {
    const sent = this.awaitingSave;
    if (!sent) return;
    for (const row of this.data || []) {
      const key = this.draftRowKey(row);
      if (key !== null && sent[key]) this.pendingChanges.add(row);
    }
    this.editDraft?.touch();
    this.cdr.markForCheck();
  }

  /** ویرایش‌های پیش‌نویس روی ردیف‌های آمده می‌نشیند (با تاریخچهٔ برگشت، مثل ویرایش دستی) */
  private applyDraftCarry(): void {
    if (!this.draftCarry.size || !this.data?.length) return;
    for (const row of this.data) {
      const key = this.draftRowKey(row);
      if (key === null) continue;
      const fields = this.draftCarry.get(key);
      if (!fields) continue;
      this.draftCarry.delete(key);
      Object.entries(fields).forEach(([field, value]) => this.onCellChange(row, field, value));
    }
    this.cdr.markForCheck();
  }

  // View Manager State
  @Input() tableName: string = '';
  isViewManagerOpen = false;
  savedViews: TableViewState[] = [];
  newViewName = '';
  isSavingView = false;
  viewToDelete: number | null = null;
  saveError: string | null = null;

  private columnDefsSub?: Subscription;
  private savedViewsSub?: Subscription;
  private localColumnsInitialized = false;
  private initialVisibleColumnsInput: string[] | null = null;
  private initialVisibleColumnsCaptured = false;
  private lastEmittedVisibleColumns: string[] | null = null;

  constructor(private cdr: ChangeDetectorRef, private tableViewApi: TableViewApiService) {}

  private captureInitialVisibleColumns(): void {
    if (this.initialVisibleColumnsCaptured) return;
    this.initialVisibleColumnsCaptured = true;
    this.initialVisibleColumnsInput = this.visibleColumns ? [...this.visibleColumns] : null;
  }

  private areStringArraysEqual(a: string[] | null | undefined, b: string[] | null | undefined): boolean {
    if (a === b) return true;
    if (!a || !b || a.length !== b.length) return false;
    return a.every((item, idx) => item === b[idx]);
  }

  private emitVisibleColumnsChanged(cols: string[]): void {
    this.lastEmittedVisibleColumns = [...cols];
    this.visibleColumnsChanged.emit([...cols]);
  }

  ngOnInit() {
    this.dateControlSubs.push(
      this.customDateStartControl.valueChanges.subscribe(v => this.onDateControlChange('start', v)),
      this.customDateEndControl.valueChanges.subscribe(v => this.onDateControlChange('end', v)),
    );
    this.captureInitialVisibleColumns();
    if (this.storageKey) {
      this.initLocalZoom();
      this.initMobileMore();
    }
    if (this.tableName) {
      this.loadSavedViews();
    }
    this.viewStateSubs.push(
      this.filterChanged.subscribe(f => this.rememberViewState({ filters: f })),
      this.sortChanged.subscribe(s => this.rememberViewState({ sort: s })),
      this.searchChanged.subscribe(q => this.rememberViewState({ search: q })),
      this.filtersCleared.subscribe(() => {
        this.markViewStateReady();
        if (this.canUseViewState()) removeTableViewState(this.viewStateKey);
      }),
    );
    this.initViewState();
  }

  // ── حافظهٔ فیلتر/مرتب‌سازی/جستجو برای بازگشت به صفحه یا بارگذاری دوباره ──
  private viewStateKey = '';
  private viewStateReady = false;
  private viewStateWaitForLoad = false;
  private unregisterLiveView: (() => void) | null = null;
  private viewStateSubs: Subscription[] = [];

  private initViewState(): void {
    this.unregisterLiveView?.();
    this.unregisterLiveView = null;
    this.viewStateKey = '';
    this.viewStateReady = false;
    this.viewStateWaitForLoad = false;
    if (!this.storageKey || typeof window === 'undefined') return;
    this.viewStateKey = tableViewStateKey(this.storageKey, window.location?.pathname || '');
    this.unregisterLiveView = registerLiveTableView(this.viewStateKey);
    // اگر صفحه در حال بارگذاری اول است، بعد از رسیدن آن برمی‌گردانیم تا پاسخ بی‌فیلتر روی پاسخ فیلتردار ننشیند
    if (this.isLoading) this.viewStateWaitForLoad = true;
    else queueMicrotask(() => this.restoreViewState());
  }

  private canUseViewState(): boolean {
    return !!this.viewStateKey && liveTableViewCount(this.viewStateKey) === 1;
  }

  private markViewStateReady(): void {
    this.viewStateReady = true;
    this.viewStateWaitForLoad = false;
  }

  private rememberViewState(patch: RememberedViewState): void {
    this.markViewStateReady();
    if (this.canUseViewState()) writeTableViewState(this.viewStateKey, patch);
  }

  private allowedFilterKeys(): Set<string> {
    const keys = new Set<string>();
    for (const col of this.allColumns) {
      const k = col.key;
      [k, `${k}_min`, `${k}_max`, `${k}_after`, `${k}_before`, col.filterMinKey?.trim(), col.filterMaxKey?.trim()]
        .forEach(x => { if (x) keys.add(x); });
    }
    return keys;
  }

  private restoreViewState(): void {
    if (this.viewStateReady || !this.viewStateKey) return;
    this.markViewStateReady();
    if (!this.canUseViewState()) return;
    const saved = readTableViewState(this.viewStateKey);
    if (!saved) return;
    const allowed = this.allowedFilterKeys();
    const hasCurrentFilters = Object.values(this.filters ?? {}).some(v => this.filterText(v) !== '');
    const filters: Record<string, string> = {};
    for (const [k, v] of Object.entries(saved.filters ?? {})) {
      if (allowed.has(k)) filters[k] = v;
    }
    let changed = false;
    if (!hasCurrentFilters && Object.keys(filters).length) {
      this.filters = filters;
      this.syncDraftInputsFromFilters();
      this.filterChanged.emit({ ...this.filters });
      changed = true;
    }
    const s = saved.sort;
    if (s?.key && this.allColumns.some(c => c.key === s.key)
        && (s.key !== this.sort?.key || s.direction !== this.sort?.direction)) {
      this.sort = { key: s.key, direction: s.direction };
      this.sortChanged.emit({ ...this.sort });
      changed = true;
    }
    if (saved.search && !this.globalSearch) {
      this.globalSearch = saved.search;
      this.searchChanged.emit(saved.search);
      changed = true;
    }
    if (changed) this.cdr.markForCheck();
  }

  ngOnChanges(changes: SimpleChanges) {
    if (changes['visibleColumns'] && !changes['visibleColumns'].firstChange) {
      const incoming = changes['visibleColumns'].currentValue as string[] | null;
      if (this.lastEmittedVisibleColumns && this.areStringArraysEqual(incoming, this.lastEmittedVisibleColumns)) {
        this.lastEmittedVisibleColumns = null;
      } else {
        this.lastEmittedVisibleColumns = null;
        this.initialVisibleColumnsInput = this.visibleColumns ? [...this.visibleColumns] : null;
        if (!changes['storageKey'] && this.storageKey && this.localColumnsInitialized) {
          this.persistLocalColumns();
        }
      }
    }

    if (changes['storageKey'] && !changes['storageKey'].firstChange) {
      this.localColumnsInitialized = false;
      this.zoomScale = 1.0;
      this.mobileMoreAll = false;
      this.mobileMoreFlipped.clear();
      this.visibleColumns = this.initialVisibleColumnsInput ? [...this.initialVisibleColumnsInput] : null;
      if (this.storageKey) {
        this.initLocalZoom();
        this.initMobileMore();
        if (this.allColumns.length > 0) {
          this.initLocalColumns();
        }
      }
    }

    if (changes['data'] && this.draftCarry.size) {
      this.applyDraftCarry();
    }

    if (changes['data'] && !changes['data'].firstChange) {
      const currentKeys = new Set((this.data ?? []).map(r => this.getRowKey(r)));
      for (const key of Array.from(this.expandedKeys)) {
        if ((!this.trackByKey || (typeof key === 'object' && key !== null)) && !currentKeys.has(key)) {
          this.expandedKeys.delete(key);
          this.expandedRowsMap.delete(key);
        }
      }
      for (const key of Array.from(this.expandedRowsMap.keys())) {
        if ((!this.trackByKey || (typeof key === 'object' && key !== null)) && !currentKeys.has(key)) {
          this.expandedRowsMap.delete(key);
        }
      }
    }

    if (changes['filters']) {
      this.cancelPendingFilterEmit();
      const incoming = changes['filters'].currentValue as Record<string, string> | null | undefined;
      this.filters = incoming ? { ...incoming } : {};
      if (!changes['filters'].firstChange) {
        this.syncDraftInputsFromFilters();
        this.cdr.markForCheck();
      }
    }

    if (changes['storageKey'] && !changes['storageKey'].firstChange) {
      this.initViewState();
    } else {
      if (this.viewStateWaitForLoad && changes['isLoading'] && !this.isLoading) {
        this.viewStateWaitForLoad = false;
        queueMicrotask(() => this.restoreViewState());
      }
      // تغییری که خود صفحه (نه جدول) در فیلتر/مرتب‌سازی می‌دهد هم به‌روز نگه داشته شود
      if (this.viewStateReady && this.canUseViewState()) {
        const patch: RememberedViewState = {};
        if (changes['filters'] && !changes['filters'].firstChange) patch.filters = { ...this.filters };
        if (changes['sort'] && !changes['sort'].firstChange) patch.sort = this.sort ? { ...this.sort } : undefined;
        if (changes['globalSearch'] && !changes['globalSearch'].firstChange) patch.search = this.globalSearch ?? '';
        if (Object.keys(patch).length) writeTableViewState(this.viewStateKey, patch);
      }
    }
  }

  ngAfterContentInit() {
    this.captureInitialVisibleColumns();
    this.initEditDraft();
    if (this.storageKey && this.allColumns.length > 0) {
      this.initLocalColumns();
    }
    if (this.filters && Object.keys(this.filters).length > 0) {
      this.syncDraftInputsFromFilters();
    }
    this.columnDefsSub = this.columnDefs?.changes.subscribe(() => {
      this.initEditDraft();
      if (this.storageKey && !this.localColumnsInitialized && this.allColumns.length > 0) {
        this.initLocalColumns();
      }
      if (this.filters && Object.keys(this.filters).length > 0) {
        this.syncDraftInputsFromFilters();
      }
      this.cdr.markForCheck();
    });
  }

  loadSavedViews() {
    this.savedViewsSub?.unsubscribe();
    this.savedViewsSub = this.tableViewApi.getAll(this.tableName).subscribe({
      next: (views) => {
        this.savedViews = views;
        const defaultView = views.find(v => v.is_last_selected);
        if (defaultView && !this.hasValidLocalColumns()) {
          this.applyView(defaultView, true); // true = silent apply
        }
        this.cdr.detectChanges();
      },
      error: () => {},
    });
  }

  saveCurrentView() {
    if (!this.newViewName) return;
    this.saveError = null;
    
    // Check for duplicate name
    if (this.savedViews.some(v => v.view_name.trim() === this.newViewName.trim())) {
      this.saveError = 'این نام تکراری است. لطفاً نام دیگری انتخاب کنید.';
      return;
    }
    
    this.isSavingView = true;
    
    // Ensure allColumns exist so we save their keys
    const currentCols = this.visibleColumns ? this.visibleColumns : this.allColumns.map(c => c.key);
    
    const payload: TableViewState = {
      table_name: this.tableName,
      view_name: this.newViewName,
      columns_state: currentCols
    };
    
    this.tableViewApi.create(payload).subscribe({
      next: (res) => {
        this.newViewName = '';
        this.isSavingView = false;
        this.isViewManagerOpen = false;
        this.saveError = null;
        this.cdr.detectChanges();
        this.loadSavedViews(); // Reload list to get the new view with ID
      },
      error: () => {
        this.isSavingView = false;
      }
    });
  }

  applyView(view: TableViewState, silent = false) {
    if (view.columns_state && view.columns_state.length > 0) {
      this.visibleColumns = [...view.columns_state];
      this.persistLocalColumns();
      if (!silent) {
        this.emitVisibleColumnsChanged(this.visibleColumns);
        this.isViewManagerOpen = false;
        
        // Tell backend this is the last selected
        if (view.id) {
          this.tableViewApi.setLastSelected(view.id).subscribe({
            next: () => {
              this.savedViews.forEach(v => v.is_last_selected = (v.id === view.id));
            },
            error: () => {},
          });
        }
      }
      this.cdr.markForCheck();
    }
  }

  deleteView(id: number) {
    // Optimistic UI update
    this.savedViews = this.savedViews.filter(v => v.id !== id);
    this.viewToDelete = null;
    this.cdr.detectChanges();
    
    this.tableViewApi.delete(id).subscribe({
      next: () => {
        this.loadSavedViews();
      },
      error: () => {
        this.loadSavedViews(); // reload on error to restore the deleted view
      }
    });
  }

  ngAfterViewInit() {
    if (typeof window !== 'undefined') {
      window.addEventListener('scroll', this.closeFilterOnViewportChange, { capture: true, passive: true });
      window.addEventListener('resize', this.closeFilterOnViewportChange, { passive: true });
    }
    this.editInputs.changes.subscribe((inputs: QueryList<ElementRef>) => {
      if (inputs.length > 0) {
        setTimeout(() => {
          const input = inputs.first.nativeElement as HTMLInputElement;
          input.focus();
          
          if (this.selectAllOnFocus) {
            input.select();
            this.selectAllOnFocus = false;
          } else if (input.type === 'text' && this.lastClickOffset !== -1) {
            const safeOffset = Math.min(this.lastClickOffset, input.value.length);
            input.setSelectionRange(safeOffset, safeOffset);
          }
        }, 10);
      }
    });
  }

  ngOnDestroy() {
    if (typeof window !== 'undefined') {
      window.removeEventListener('scroll', this.closeFilterOnViewportChange, { capture: true });
      window.removeEventListener('resize', this.closeFilterOnViewportChange);
    }
    this.scrollWrapObserver?.disconnect();
    if (this.filterTimeout) {
      clearTimeout(this.filterTimeout);
    }
    if (this.searchTimeout) {
      clearTimeout(this.searchTimeout);
    }
    this.dateControlSubs.forEach(s => s.unsubscribe());
    this.viewStateSubs.forEach(s => s.unsubscribe());
    this.unregisterLiveView?.();
    this.unregisterLiveView = null;
    this.dateControlSubs = [];
    this.columnDefsSub?.unsubscribe();
    this.savedViewsSub?.unsubscribe();
    this.editDraft?.destroy();
  }

  onRowClicked(row: any, event: MouseEvent) {
    const target = event.target as HTMLElement;
    if (target && target.closest('button, input, select, textarea, a, label, [table-row-actions], .no-row-click, .editing-cell-input')) {
      return;
    }
    this.rowClick.emit(row);
  }

  onRowKeyEnter(row: any, event: Event) {
    if (!this.rowKeyboard || event.target !== event.currentTarget) {
      return;
    }
    event.preventDefault();
    this.rowClick.emit(row);
  }

  zoomIn() {
    this.zoomScale = Math.min(Math.round((this.zoomScale + this.zoomStep) * 100) / 100, this.zoomMax);
    this.persistLocalZoom();
    this.cdr.markForCheck();
  }

  zoomOut() {
    this.zoomScale = Math.max(Math.round((this.zoomScale - this.zoomStep) * 100) / 100, this.zoomMin);
    this.persistLocalZoom();
    this.cdr.markForCheck();
  }

  resetZoom() {
    this.zoomScale = 1.0;
    this.persistLocalZoom();
    this.cdr.markForCheck();
  }

  private get zoomStorageKey(): string {
    return `dt:${this.storageKey}:zoom`;
  }

  private get columnsStorageKey(): string {
    return `dt:${this.storageKey}:columns`;
  }

  private initLocalZoom(): void {
    if (!this.storageKey) return;
    try {
      if (typeof localStorage !== 'undefined') {
        const raw = localStorage.getItem(this.zoomStorageKey);
        if (raw !== null) {
          const trimmed = raw.trim();
          const parsed = trimmed ? Number(trimmed) : NaN;
          if (Number.isFinite(parsed) && parsed >= this.zoomMin && parsed <= this.zoomMax) {
            this.zoomScale = Math.round(parsed * 100) / 100;
          }
        }
      }
    } catch {}
  }

  private persistLocalZoom(): void {
    if (!this.storageKey) return;
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(this.zoomStorageKey, String(this.zoomScale));
      }
    } catch {}
  }

  private hasValidLocalColumns(): boolean {
    if (!this.storageKey) return false;
    try {
      if (typeof localStorage === 'undefined') return false;
      const raw = localStorage.getItem(this.columnsStorageKey);
      if (raw === null) return false;
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return false;
      const keys = parsed.filter((k): k is string => typeof k === 'string');
      if (keys.length === 0) return false;
      if (this.allColumns.length > 0) {
        const knownKeys = new Set(this.allColumns.map(c => c.key));
        return keys.some(k => knownKeys.has(k));
      }
      return true;
    } catch {
      return false;
    }
  }

  private get defaultColumnKeys(): string[] {
    return this.initialVisibleColumnsInput ?? this.allColumns.map(c => c.key);
  }

  private initLocalColumns(): void {
    if (!this.storageKey || this.allColumns.length === 0) return;
    this.localColumnsInitialized = true;
    try {
      if (typeof localStorage !== 'undefined') {
        const raw = localStorage.getItem(this.columnsStorageKey);
        if (raw !== null) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) {
            const knownKeys = new Set(this.allColumns.map(c => c.key));
            const valid = Array.from(
              new Set(parsed.filter((k): k is string => typeof k === 'string' && knownKeys.has(k)))
            );
            if (valid.length > 0) {
              this.visibleColumns = valid;
            }
          }
        }
      }
    } catch {}
  }

  private persistLocalColumns(): void {
    if (!this.storageKey) return;
    try {
      if (typeof localStorage !== 'undefined') {
        const cols = this.visibleColumns ?? this.allColumns.map(c => c.key);
        localStorage.setItem(this.columnsStorageKey, JSON.stringify(cols));
      }
    } catch {}
  }

  get hasCustomView(): boolean {
    if (this.sort?.key) return true;
    if (this.resetIncludesZoom && Math.round(this.zoomScale * 100) !== 100) return true;
    const current = this.visibleColumns ?? this.allColumns.map(c => c.key);
    const defaults = this.defaultColumnKeys;
    if (current.length !== defaults.length) return true;
    if (current.some((k, i) => k !== defaults[i])) return true;
    return false;
  }

  /**
   * نمای جدول را به پیش‌فرض اولیه بازمی‌گرداند. اگر مرتب‌سازی فعال بوده باشد،
   * رویداد `sortChanged` با `{ key: null, direction: 'asc' }` منتشر می‌شود.
   */
  resetView(): void {
    const hadSort = !!this.sort?.key;
    const defaults = [...this.defaultColumnKeys];
    this.visibleColumns = [...defaults];
    this.sort = { key: null, direction: 'asc' };
    this.isColumnToggleOpen = false;
    this.persistLocalColumns();
    if (this.resetIncludesZoom) {
      this.zoomScale = 1.0;
      this.persistLocalZoom();
    }
    this.emitVisibleColumnsChanged(defaults);
    if (hadSort) {
      this.sortChanged.emit({ key: null, direction: 'asc' });
    }
    this.cdr.markForCheck();
  }

  onDragStart(event: DragEvent, index: number) {
    this.draggedColumnIndex = index;
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'move';
    }
  }

  onDragOver(event: DragEvent, index: number) {
    event.preventDefault(); // Necessary to allow dropping
    this.dragOverColumnIndex = index;
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = 'move';
    }
  }

  onDrop(event: DragEvent, index: number) {
    event.preventDefault();
    if (this.draggedColumnIndex > -1 && this.draggedColumnIndex !== index) {
      const cols = [...this.columns];
      const draggedCol = cols[this.draggedColumnIndex];
      
      if (!this.visibleColumns) {
        this.visibleColumns = this.allColumns.map(c => c.key);
      }
      
      const draggedKey = draggedCol.key;
      const targetKey = cols[index].key;
      
      const currentKeys = [...this.visibleColumns];
      const fromIdx = currentKeys.indexOf(draggedKey);
      const toIdx = currentKeys.indexOf(targetKey);
      
      if (fromIdx > -1 && toIdx > -1) {
        currentKeys.splice(fromIdx, 1);
        currentKeys.splice(toIdx, 0, draggedKey);
        this.visibleColumns = currentKeys;
        this.persistLocalColumns();
        this.emitVisibleColumnsChanged(this.visibleColumns);
      }
    }
    this.draggedColumnIndex = -1;
    this.dragOverColumnIndex = -1;
  }

  onDragEnd() {
    this.draggedColumnIndex = -1;
    this.dragOverColumnIndex = -1;
  }

  onGlobalSearch(event: Event) {
    const value = (event.target as HTMLInputElement).value;
    if (this.searchTimeout) {
      clearTimeout(this.searchTimeout);
    }
    this.searchTimeout = setTimeout(() => {
      this.searchTimeout = null;
      this.searchChanged.emit(value);
    }, 400);
  }

  /** ارسال تأخیری `onFilter` را لغو می‌کند تا تغییر بیرونی یا دکمه‌های فیلتر با مقدار کهنه بازنویسی نشوند. */
  private cancelPendingFilterEmit(): void {
    if (this.filterTimeout) {
      clearTimeout(this.filterTimeout);
      this.filterTimeout = null;
    }
  }

  /** مقدار فیلتر را (حتی عدد `0`) به رشتهٔ تمیز تبدیل می‌کند. */
  private filterText(v: unknown): string {
    return v !== null && v !== undefined ? String(v).trim() : '';
  }

  /** مقدار ورودی فیلتر بدون trim (تا فاصلهٔ در حال تایپ حذف نشود) و با حفظ عدد `0`. */
  filterInputValue(key: string): string {
    const v = this.filters?.[key];
    return v !== null && v !== undefined ? String(v) : '';
  }

  private getColumnByKey(key: string): TableColumnDirective | undefined {
    return this.allColumns.find(c => c.key === key);
  }

  private hasCustomRangeKeys(col?: TableColumnDirective): boolean {
    return Boolean(col?.filterMinKey?.trim() || col?.filterMaxKey?.trim());
  }

  private getRangeFilterKeys(key: string, col?: TableColumnDirective): { minKey: string; maxKey: string } {
    const resolved = col ?? this.getColumnByKey(key);
    return {
      minKey: resolved?.filterMinKey?.trim() || `${key}_min`,
      maxKey: resolved?.filterMaxKey?.trim() || `${key}_max`,
    };
  }

  private getDateFilterKeys(key: string, col?: TableColumnDirective): { minKey: string; maxKey: string } {
    const resolved = col ?? this.getColumnByKey(key);
    return {
      minKey: resolved?.filterMinKey?.trim() || `${key}_after`,
      maxKey: resolved?.filterMaxKey?.trim() || `${key}_before`,
    };
  }

  /**
   * مقدار ISO بیرونی را به پیش‌نویس میلادی (`YYYY-MM-DD`، همان قالب `gregorian` دیت‌پیکر)
   * و متن شمسی قابل نمایش در ورودی تبدیل می‌کند؛ مقدار نامعتبر `null` برمی‌گرداند.
   */
  private isoToDateDraft(raw: string): { draft: string; display: string } | null {
    if (!raw) return null;
    const d = new Date(raw);
    if (Number.isNaN(d.getTime())) return null;
    const pad = (n: number) => (n < 10 ? '0' + n : String(n));
    const j = gregorianToJalali(d.getFullYear(), d.getMonth() + 1, d.getDate());
    return {
      draft: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
      display: `${j.jy}/${pad(j.jm)}/${pad(j.jd)}`,
    };
  }

  private resetDateDrafts(): void {
    this.customDateStart = '';
    this.customDateEnd = '';
    this.customDateDisplay = { start: '', end: '' };
    this.dateDraftOrigin = null;
    this.customDateStartControl.setValue('', { emitEvent: false });
    this.customDateEndControl.setValue('', { emitEvent: false });
  }

  /**
   * انتخاب از تقویم، تایپ یا پاک کردن ورودی تاریخ، پیش‌نویس همان کران را به‌روز می‌کند
   * (مقدار کنترل همیشه شمسی کامل یا خالی است). ستون `shamsi` همان متن شمسی را نگه می‌دارد؛
   * ستون `iso` پیش‌نویس میلادی `YYYY-MM-DD` می‌سازد.
   */
  private onDateControlChange(bound: 'start' | 'end', value: unknown): void {
    const text = this.filterText(value);
    const col = this.activeFilterDropdown ? this.getColumnByKey(this.activeFilterDropdown) : undefined;
    const isShamsi = col?.dateRangeValue === 'shamsi';
    const draft = isShamsi ? text : (text ? toGregorianDay(text) : '');
    if (bound === 'start') {
      this.customDateStart = draft;
    } else {
      this.customDateEnd = draft;
    }
    this.customDateDisplay[bound] = isShamsi || draft ? text : '';
  }

  private syncRangeDraftsForColumn(col: TableColumnDirective): void {
    const { minKey, maxKey } = this.getRangeFilterKeys(col.key, col);
    const minStr = this.filterText(this.filters?.[minKey]);
    const maxStr = this.filterText(this.filters?.[maxKey]);
    const minNum = minStr !== '' ? Number(minStr) : null;
    const maxNum = maxStr !== '' ? Number(maxStr) : null;
    this.customRangeStart = minNum !== null && Number.isFinite(minNum) ? minNum : null;
    this.customRangeEnd = maxNum !== null && Number.isFinite(maxNum) ? maxNum : null;
  }

  private syncDateDraftsForColumn(col: TableColumnDirective): void {
    const { minKey, maxKey } = this.getDateFilterKeys(col.key, col);
    const minVal = this.filterText(this.filters?.[minKey]);
    const maxVal = this.filterText(this.filters?.[maxKey]);
    if (col.dateRangeValue === 'shamsi') {
      this.customDateStart = minVal;
      this.customDateEnd = maxVal;
      this.customDateDisplay = { start: minVal, end: maxVal };
      this.dateDraftOrigin = null;
      this.customDateStartControl.setValue(minVal, { emitEvent: false });
      this.customDateEndControl.setValue(maxVal, { emitEvent: false });
      return;
    }
    // ISO: کران نامعتبر/نمایش‌ناپذیر مسلح نمی‌ماند؛ کران معتبر به شمسی نمایش داده می‌شود.
    const start = this.isoToDateDraft(minVal);
    const end = this.isoToDateDraft(maxVal);
    this.customDateStart = start?.draft ?? '';
    this.customDateEnd = end?.draft ?? '';
    this.customDateDisplay = { start: start?.display ?? '', end: end?.display ?? '' };
    this.dateDraftOrigin = {
      key: col.key,
      startRaw: start ? minVal : '',
      startDraft: start?.draft ?? '',
      endRaw: end ? maxVal : '',
      endDraft: end?.draft ?? '',
    };
    this.customDateStartControl.setValue(this.customDateDisplay.start, { emitEvent: false });
    this.customDateEndControl.setValue(this.customDateDisplay.end, { emitEvent: false });
  }

  private syncDraftInputsFromFilters(): void {
    const cols = this.allColumns;
    if (cols.length === 0) return;

    const openCol = this.activeFilterDropdown ? this.getColumnByKey(this.activeFilterDropdown) : undefined;
    if (openCol?.filterType === 'range') {
      this.syncRangeDraftsForColumn(openCol);
    } else {
      const rangeCols = cols.filter(c => c.filterType === 'range');
      const activeRangeCol = rangeCols.find(c => {
        const { minKey, maxKey } = this.getRangeFilterKeys(c.key, c);
        return Boolean(this.filterText(this.filters?.[minKey]) || this.filterText(this.filters?.[maxKey]));
      });
      if (activeRangeCol) {
        this.syncRangeDraftsForColumn(activeRangeCol);
      } else if (rangeCols.length > 0) {
        this.customRangeStart = null;
        this.customRangeEnd = null;
      }
    }

    if (openCol && (openCol.filterType === 'date' || openCol.filterType === 'date_range')) {
      this.syncDateDraftsForColumn(openCol);
    } else {
      const dateCols = cols.filter(c => c.filterType === 'date' || c.filterType === 'date_range');
      const activeDateCol = dateCols.find(c => {
        const { minKey, maxKey } = this.getDateFilterKeys(c.key, c);
        return Boolean(this.filterText(this.filters?.[minKey]) || this.filterText(this.filters?.[maxKey]));
      });
      if (activeDateCol) {
        this.syncDateDraftsForColumn(activeDateCol);
      } else if (dateCols.length > 0) {
        this.resetDateDrafts();
      }
    }
  }

  getRangeFilterLabel(col: TableColumnDirective): string {
    const { minKey, maxKey } = this.getRangeFilterKeys(col.key, col);
    const minVal = this.filterText(this.filters?.[minKey]);
    const maxVal = this.filterText(this.filters?.[maxKey]);
    if (minVal && maxVal) return `از ${minVal} تا ${maxVal}`;
    if (minVal) return `بیشتر از ${minVal}`;
    if (maxVal) return `کمتر از ${maxVal}`;
    if (this.hasCustomRangeKeys(col)) return 'همه مقادیر';
    return this.filterText(this.filters?.[col.key]) || 'همه مقادیر';
  }

  getDateFilterLabel(col: TableColumnDirective): string {
    const { minKey, maxKey } = this.getDateFilterKeys(col.key, col);
    const minVal = this.filterText(this.filters?.[minKey]);
    const maxVal = this.filterText(this.filters?.[maxKey]);

    if (this.hasCustomRangeKeys(col)) {
      // کلیدهای سفارشی: برچسب فقط از کران‌ها ساخته می‌شود (هیچ متن خلاصه‌ای در `filters[col.key]` نوشته نمی‌شود).
      const show = (v: string) => (col.dateRangeValue === 'shamsi' ? v : (this.isoToDateDraft(v)?.display ?? v));
      if (minVal && maxVal) return `از ${show(minVal)} تا ${show(maxVal)}`;
      if (minVal) return `از ${show(minVal)}`;
      if (maxVal) return `تا ${show(maxVal)}`;
      return 'همه زمان‌ها';
    }

    const summary = this.filterText(this.filters?.[col.key]);
    if (summary && summary !== 'بازه انتخابی') {
      return summary;
    }
    if (minVal && maxVal) {
      if (col.dateRangeValue === 'shamsi' || !summary) return `از ${minVal} تا ${maxVal}`;
      return summary;
    }
    if (minVal) {
      if (col.dateRangeValue === 'shamsi' || !summary) return `از ${minVal}`;
      return summary;
    }
    if (maxVal) {
      if (col.dateRangeValue === 'shamsi' || !summary) return `تا ${maxVal}`;
      return summary;
    }
    return summary || 'همه زمان‌ها';
  }

  /**
   * چیپ‌های فیلتر فعال؛ فقط برای ستون‌های تعریف‌شده در `allColumns` ساخته می‌شوند تا
   * کلیدهای کمکی/ناشناخته هرگز با نام خام انگلیسی نمایش داده نشوند.
   */
  get activeFilterChips(): ActiveFilterChip[] {
    if (!this.filters) return [];
    const chips: ActiveFilterChip[] = [];

    for (const col of this.allColumns) {
      const colLabel = col.label || col.key;
      if (col.filterType === 'checkbox' || col.filterType === 'checkbox_text') {
        const raw = this.filterText(this.filters[col.key]);
        if (raw) {
          const vals = Array.from(new Set(raw.split(',').map(v => v.trim()).filter(Boolean)));
          for (const val of vals) {
            const optLabel = col.filterOptions.find(o => o.value === val)?.label ?? val;
            chips.push({
              id: `opt:${col.key}:${val}`,
              key: col.key,
              label: colLabel,
              valueLabel: optLabel,
              clearKeys: [col.key],
              clearValue: val,
            });
          }
        }
        if (col.filterType === 'checkbox_text') {
          const searchKey = `${col.key}_search`;
          const searchVal = this.filterText(this.filters[searchKey]);
          if (searchVal) {
            chips.push({
              id: `search:${searchKey}`,
              key: searchKey,
              label: colLabel,
              valueLabel: searchVal,
              clearKeys: [searchKey],
            });
          }
        }
      } else if (col.filterType === 'range') {
        const { minKey, maxKey } = this.getRangeFilterKeys(col.key, col);
        const custom = this.hasCustomRangeKeys(col);
        const minVal = this.filterText(this.filters[minKey]);
        const maxVal = this.filterText(this.filters[maxKey]);
        const summary = custom ? '' : this.filterText(this.filters[col.key]);
        if (minVal || maxVal || summary) {
          chips.push({
            id: `range:${col.key}`,
            key: col.key,
            label: colLabel,
            valueLabel: this.getRangeFilterLabel(col),
            clearKeys: custom ? Array.from(new Set([minKey, maxKey])) : Array.from(new Set([col.key, minKey, maxKey])),
          });
        }
      } else if (col.filterType === 'date' || col.filterType === 'date_range') {
        const { minKey, maxKey } = this.getDateFilterKeys(col.key, col);
        const custom = this.hasCustomRangeKeys(col);
        const minVal = this.filterText(this.filters[minKey]);
        const maxVal = this.filterText(this.filters[maxKey]);
        const summary = custom ? '' : this.filterText(this.filters[col.key]);
        if (minVal || maxVal || summary) {
          chips.push({
            id: `date:${col.key}`,
            key: col.key,
            label: colLabel,
            valueLabel: this.getDateFilterLabel(col),
            clearKeys: custom ? Array.from(new Set([minKey, maxKey])) : Array.from(new Set([col.key, minKey, maxKey])),
          });
        }
      } else {
        const val = this.filterText(this.filters[col.key]);
        if (val) {
          chips.push({
            id: `text:${col.key}`,
            key: col.key,
            label: colLabel,
            valueLabel: val,
            clearKeys: [col.key],
          });
        }
      }
    }

    return chips;
  }

  removeFilterChip(chip: ActiveFilterChip): void {
    this.cancelPendingFilterEmit();
    const next = { ...this.filters };
    if (chip.clearValue !== undefined) {
      const current = this.filterText(next[chip.key]);
      const remaining = Array.from(new Set((current ? current.split(',') : [])
        .map(v => v.trim())
        .filter(v => v && v !== chip.clearValue)));
      if (remaining.length > 0) {
        next[chip.key] = remaining.join(',');
      } else {
        delete next[chip.key];
      }
    } else {
      for (const k of chip.clearKeys) {
        delete next[k];
      }
      const col = this.getColumnByKey(chip.key);
      if (col?.filterType === 'range') {
        this.customRangeStart = null;
        this.customRangeEnd = null;
      } else if (col?.filterType === 'date' || col?.filterType === 'date_range') {
        this.resetDateDrafts();
      }
    }
    this.filters = next;
    this.filterChanged.emit({ ...this.filters });
    this.cdr.markForCheck();
  }

  applyCustomRange(key: string) {
    this.cancelPendingFilterEmit();
    const col = this.getColumnByKey(key);
    const custom = this.hasCustomRangeKeys(col);
    const { minKey, maxKey } = this.getRangeFilterKeys(key, col);
    const startText = this.filterText(this.customRangeStart);
    const endText = this.filterText(this.customRangeEnd);
    const hasStart = startText !== '';
    const hasEnd = endText !== '';
    if (hasStart || hasEnd) {
      const next = { ...this.filters };
      if (!custom) {
        let label = '';
        if (hasStart && hasEnd) {
          label = `از ${startText} تا ${endText}`;
        } else if (hasStart) {
          label = `بیشتر از ${startText}`;
        } else {
          label = `کمتر از ${endText}`;
        }
        next[key] = label;
      }
      if (hasStart) {
        next[minKey] = startText;
      } else {
        delete next[minKey];
      }
      if (hasEnd) {
        next[maxKey] = endText;
      } else {
        delete next[maxKey];
      }
      this.filters = next;
      this.filterChanged.emit({ ...this.filters });
    } else {
      // اعمال با هر دو کران خالی = پاک کردن فیلتر فعال همین ستون.
      const clearKeys = custom ? [minKey, maxKey] : [key, minKey, maxKey];
      if (clearKeys.some(k => this.filterText(this.filters?.[k]) !== '')) {
        const next = { ...this.filters };
        clearKeys.forEach(k => delete next[k]);
        this.filters = next;
        this.filterChanged.emit({ ...this.filters });
      }
    }
    this.closeFilterDropdown();
    this.cdr.detectChanges();
  }

  clearCustomDateRange(key: string) {
    this.cancelPendingFilterEmit();
    const col = this.getColumnByKey(key);
    const { minKey, maxKey } = this.getDateFilterKeys(key, col);
    this.resetDateDrafts();

    const newFilters = { ...this.filters };
    if (!this.hasCustomRangeKeys(col)) {
      delete newFilters[key];
    }
    delete newFilters[minKey];
    delete newFilters[maxKey];
    this.filters = newFilters;
    this.filterChanged.emit({ ...this.filters });
    this.closeFilterDropdown();
    this.cdr.detectChanges();
  }

  clearCustomRange(key: string) {
    this.cancelPendingFilterEmit();
    const col = this.getColumnByKey(key);
    const { minKey, maxKey } = this.getRangeFilterKeys(key, col);
    const newFilters = { ...this.filters };
    if (!this.hasCustomRangeKeys(col)) {
      delete newFilters[key];
    }
    delete newFilters[minKey];
    delete newFilters[maxKey];
    this.filters = newFilters;
    this.customRangeStart = null;
    this.customRangeEnd = null;
    this.closeFilterDropdown();
    this.filterChanged.emit({ ...this.filters });
    this.cdr.detectChanges();
  }

  dateFilterOptions = [
    { label: 'همه زمان‌ها', value: '' },
    { label: 'یک ساعت قبل', value: '1h' },
    { label: 'سه ساعت قبل', value: '3h' },
    { label: 'شش ساعت قبل', value: '6h' },
    { label: 'امروز', value: 'today' },
    { label: 'دیروز', value: 'yesterday' },
    { label: 'یک هفته قبل', value: '1w' },
    { label: 'انتخاب بازه', value: 'custom' }
  ];

  closeFilterDropdown(): void {
    this.activeFilterDropdown = null;
    this.showCustomDateRange = false;
    this.filterDropdownTop = null;
    this.filterDropdownRight = null;
  }

  toggleFilterDropdown(key: string, ev?: MouseEvent) {
    if (this.activeFilterDropdown === key) {
      this.closeFilterDropdown();
    } else {
      this.activeFilterDropdown = key;
      this.showCustomDateRange = false;
      const col = this.getColumnByKey(key);
      if (col?.filterType === 'range') {
        this.syncRangeDraftsForColumn(col);
      } else if (col?.filterType === 'date' || col?.filterType === 'date_range') {
        this.syncDateDraftsForColumn(col);
      }
      const target = (ev?.currentTarget || ev?.target) as HTMLElement | null;
      const rect = target?.getBoundingClientRect?.();
      if (rect && rect.width > 0 && rect.height > 0 && typeof window !== 'undefined') {
        // پنل داخل جدولِ zoom‌شده است: مختصات viewport بر ضریب zoom تقسیم می‌شود
        // تا پس از ضرب شدن در zoom دقیقاً زیر دکمه بنشیند.
        const zoom = this.zoomScale > 0 ? this.zoomScale : 1;
        const panelWidth = ((col?.filterType === 'date' || col?.filterType === 'date_range') ? 256 : 192) * zoom;
        const maxTop = Math.max(8, window.innerHeight - 280 * zoom);
        const top = Math.min(rect.bottom + 4, maxTop);
        const rawRight = window.innerWidth - rect.right;
        const maxRight = Math.max(8, window.innerWidth - panelWidth - 8);
        const right = Math.min(Math.max(8, rawRight), maxRight);
        this.filterDropdownTop = Math.round((top / zoom) * 100) / 100;
        this.filterDropdownRight = Math.round((right / zoom) * 100) / 100;
      } else {
        this.filterDropdownTop = null;
        this.filterDropdownRight = null;
      }
    }
    this.cdr.detectChanges();
  }

  hasFilter(key: string): boolean {
    return this.filterText(this.filters[key]).length > 0;
  }

  isFilterOptionSelected(key: string, value: string): boolean {
    const current = this.filterText(this.filters[key]);
    if (!current) return false;
    return current.split(',').map(v => v.trim()).includes(value);
  }

  toggleFilterOption(key: string, value: string): void {
    this.cancelPendingFilterEmit();
    const current = this.filterText(this.filters[key]);
    let selected = Array.from(new Set(current ? current.split(',').map(v => v.trim()).filter(Boolean) : []));
    if (selected.includes(value)) {
      selected = selected.filter(v => v !== value);
    } else {
      selected.push(value);
    }
    
    if (selected.length > 0) {
      this.filters = { ...this.filters, [key]: selected.join(',') };
    } else {
      const newFilters = { ...this.filters };
      delete newFilters[key];
      this.filters = newFilters;
    }
    this.filterChanged.emit({ ...this.filters });
  }

  /** پیش‌نویس میلادی را با اطمینان به ISO تبدیل می‌کند؛ کران دست‌نخورده همان مقدار خام بیرونی را نگه می‌دارد. */
  private resolveIsoBound(key: string, bound: 'start' | 'end', draft: string): string {
    if (!draft) return '';
    const origin = this.dateDraftOrigin;
    if (origin && origin.key === key) {
      const raw = bound === 'start' ? origin.startRaw : origin.endRaw;
      const originDraft = bound === 'start' ? origin.startDraft : origin.endDraft;
      if (raw && draft === originDraft) return raw;
    }
    const d = new Date(draft);
    if (Number.isNaN(d.getTime())) return '';
    if (bound === 'end') {
      d.setHours(23, 59, 59, 999);
    }
    return d.toISOString();
  }

  applyCustomDateRange(key: string) {
    this.cancelPendingFilterEmit();
    const col = this.getColumnByKey(key);
    const isShamsi = col?.dateRangeValue === 'shamsi';
    const custom = this.hasCustomRangeKeys(col);
    const { minKey, maxKey } = this.getDateFilterKeys(key, col);
    const startDraft = this.filterText(this.customDateStart);
    const endDraft = this.filterText(this.customDateEnd);
    const startVal = isShamsi ? startDraft : this.resolveIsoBound(key, 'start', startDraft);
    const endVal = isShamsi ? endDraft : this.resolveIsoBound(key, 'end', endDraft);

    if (startVal || endVal) {
      const next = { ...this.filters };
      if (!custom) {
        next[key] = isShamsi
          ? (startVal && endVal ? `از ${startVal} تا ${endVal}` : startVal ? `از ${startVal}` : `تا ${endVal}`)
          : 'بازه انتخابی';
      }
      if (startVal) {
        next[minKey] = startVal;
      } else {
        delete next[minKey];
      }
      if (endVal) {
        next[maxKey] = endVal;
      } else {
        delete next[maxKey];
      }
      this.filters = next;
      this.filterChanged.emit({ ...this.filters });
    } else {
      const inputsEmpty = !this.filterText(this.customDateStartControl.value) && !this.filterText(this.customDateEndControl.value);
      if (inputsEmpty) {
        // اعمال با هر دو ورودی خالی = پاک کردن فیلتر فعال همین ستون.
        const clearKeys = custom ? [minKey, maxKey] : [key, minKey, maxKey];
        if (clearKeys.some(k => this.filterText(this.filters?.[k]) !== '')) {
          const next = { ...this.filters };
          clearKeys.forEach(k => delete next[k]);
          this.filters = next;
          this.filterChanged.emit({ ...this.filters });
        }
        this.resetDateDrafts();
      }
    }
    this.closeFilterDropdown();
    this.cdr.detectChanges();
  }

  applyDateFilter(key: string, value: string, label: string) {
    if (value === 'custom') {
      this.showCustomDateRange = true;
      return;
    }

    this.cancelPendingFilterEmit();
    const col = this.getColumnByKey(key);
    // پیش‌تنظیم‌های نسبی/میلادی برای ستون شمسی معنا ندارند و نباید ISO در کلیدهای شمسی بنویسند.
    if (value && col?.dateRangeValue === 'shamsi') {
      return;
    }
    const custom = this.hasCustomRangeKeys(col);
    const { minKey, maxKey } = this.getDateFilterKeys(key, col);
    if (!value) {
      const newFilters = { ...this.filters };
      if (!custom) {
        delete newFilters[key];
      }
      delete newFilters[minKey];
      delete newFilters[maxKey];
      this.filters = newFilters;
      this.resetDateDrafts();
    } else {
      const next = { ...this.filters };
      if (!custom) {
        next[key] = label;
      }
      const now = new Date();
      let afterDate = new Date();
      let beforeDate: Date | null = null;

      if (value === '1h') {
        afterDate.setHours(now.getHours() - 1);
      } else if (value === '3h') {
        afterDate.setHours(now.getHours() - 3);
      } else if (value === '6h') {
        afterDate.setHours(now.getHours() - 6);
      } else if (value === 'today') {
        afterDate.setHours(0, 0, 0, 0);
      } else if (value === 'yesterday') {
        afterDate.setDate(now.getDate() - 1);
        afterDate.setHours(0, 0, 0, 0);
        beforeDate = new Date(now);
        beforeDate.setHours(0, 0, 0, 0);
      } else if (value === '1w') {
        afterDate.setDate(now.getDate() - 7);
      }

      next[minKey] = afterDate.toISOString();
      if (beforeDate) {
        next[maxKey] = beforeDate.toISOString();
      } else {
        delete next[maxKey];
      }
      this.filters = next;
    }
    this.closeFilterDropdown();
    this.filterChanged.emit({ ...this.filters });
  }

  get allColumns(): TableColumnDirective[] {
    return this.columnDefs?.toArray() ?? [];
  }

  get columns(): TableColumnDirective[] {
    const all = this.allColumns;
    if (!this.visibleColumns) return all;
    return this.visibleColumns
      .map(key => all.find(c => c.key === key))
      .filter((c): c is TableColumnDirective => c !== undefined);
  }

  isColumnVisible(key: string): boolean {
    if (!this.visibleColumns) return true;
    return this.visibleColumns.includes(key);
  }

  toggleColumnVisibility(key: string): void {
    const next = [...(this.visibleColumns ?? this.allColumns.map(c => c.key))];
    const idx = next.indexOf(key);
    if (idx >= 0) {
      next.splice(idx, 1);
    } else {
      next.push(key);
    }
    this.visibleColumns = next;
    this.persistLocalColumns();
    this.emitVisibleColumnsChanged(next);
    this.cdr.markForCheck();
  }

  toggleAllColumns(event: Event): void {
    const checked = (event.target as HTMLInputElement).checked;
    const kept = new Set(this.minVisibleColumns ?? []);
    const next = checked ? this.allColumns.map(c => c.key) : this.allColumns.map(c => c.key).filter(k => kept.has(k));
    this.visibleColumns = next;
    this.persistLocalColumns();
    this.emitVisibleColumnsChanged(next);
    this.cdr.markForCheck();
  }

  get hasActionsColumn(): boolean {
    return this.hasActions || !!this.rowActionsTpl || !!this.rowExtraTpl || !!this.rowDetailTpl;
  }

  isRowExpanded(row: any): boolean {
    return this.expandedKeys.has(this.getRowKey(row));
  }

  toggleRowExpand(row: any, event?: Event): void {
    if (event) {
      event.stopPropagation();
    }
    const key = this.getRowKey(row);
    const wasExpanded = this.expandedKeys.has(key);
    if (wasExpanded) {
      this.expandedKeys.delete(key);
      this.expandedRowsMap.delete(key);
    } else {
      if (!this.multiExpand) {
        for (const prevKey of Array.from(this.expandedKeys)) {
          if (prevKey !== key) {
            const prevRow =
              this.data.find(r => this.getRowKey(r) === prevKey) ??
              this.expandedRowsMap.get(prevKey);
            this.expandedKeys.delete(prevKey);
            this.expandedRowsMap.delete(prevKey);
            if (prevRow !== undefined) {
              this.rowExpandedChange.emit({ row: prevRow, expanded: false });
            }
          }
        }
      }
      this.expandedKeys.add(key);
      this.expandedRowsMap.set(key, row);
    }
    this.rowExpandedChange.emit({ row, expanded: !wasExpanded });
    this.cdr.markForCheck();
  }

  isValidFooterValue(val: string | number | null | undefined): boolean {
    return val !== null && val !== undefined && (typeof val !== 'number' || Number.isFinite(val));
  }

  get hasFooter(): boolean {
    return this.columns.some(c => this.isValidFooterValue(c.footer));
  }

  get footerLabelColumn(): TableColumnDirective | null {
    return this.columns.find(c => !this.isValidFooterValue(c.footer)) ?? null;
  }

  isNumberValue(val: string | number | null | undefined): val is number {
    return typeof val === 'number' && Number.isFinite(val);
  }

  get totalColumns(): number {
    let count = this.columns.length;
    if (this.selectable) count++;
    if (this.showRowNumber) count++;
    if (this.hasActionsColumn) count++;
    return count;
  }

  getAriaSort(col: TableColumnDirective): 'ascending' | 'descending' | 'none' | null {
    if (!col.sortable) return null;
    if (this.sort?.key === col.key) {
      return this.sort.direction === 'asc' ? 'ascending' : 'descending';
    }
    return 'none';
  }

  get isAllSelected(): boolean {
    return this.data.length > 0 && this.data.every((row) => this.selectedIds.has(this.getRowKey(row)));
  }

  get selectedCount(): number {
    return this.selectedIds.size;
  }

  get hasActiveFilters(): boolean {
    if (!this.filters) return false;
    return Object.values(this.filters).some((v) => this.filterText(v).length > 0);
  }

  get hasMobileHeaderContent(): boolean {
    return (
      this.alwaysShowHeader ||
      this.showGlobalSearch ||
      this.selectionMode === 'all' ||
      this.selectionMode === 'page' ||
      this.selectedCount > 0 ||
      this.editHistory.length > 0 ||
      (this.showClearFilters && this.hasActiveFilters)
    );
  }

  get totalPages(): number {
    return Math.ceil(this.totalCount / this.pageSize) || 1;
  }

  get startIndex(): number {
    return (this.currentPage - 1) * this.pageSize + 1;
  }

  get endIndex(): number {
    return Math.min(this.currentPage * this.pageSize, this.totalCount);
  }

  get visiblePages(): number[] {
    const pages: number[] = [];
    const start = Math.max(1, this.currentPage - 2);
    const end = Math.min(this.totalPages, this.currentPage + 2);
    for (let i = start; i <= end; i++) pages.push(i);
    return pages;
  }

  /**
   * رکوردهای ساخته‌شده در حالت آفلاین هنوز `id` سرور را ندارند و فقط
   * `_offlineId` دارند. بازگشت خود شیء به‌عنوان آخرین fallback تضمین می‌کند
   * کلید هرگز تکراری نشود (وگرنه @for خطای NG0955 می‌دهد).
   */
  getRowKey = (row: any) => row?.[this.trackByKey] ?? row?.['_offlineId'] ?? row;

  trackByFn = (row: any) => this.getRowKey(row);

  handleSort(key: string): void {
    if (this.sort.key === key) {
      this.sort = { key, direction: this.sort.direction === 'asc' ? 'desc' : 'asc' };
    } else {
      this.sort = { key, direction: this.getColumnByKey(key)?.firstSortDirection ?? 'asc' };
    }
    this.sortChanged.emit({ ...this.sort });
  }

  onFilter(key: string, value: string): void {
    if (this.filterTimeout) {
      clearTimeout(this.filterTimeout);
    }
    
    if (value.trim() === '') {
      const newFilters = { ...this.filters };
      delete newFilters[key];
      this.filters = newFilters;
    } else {
      this.filters = { ...this.filters, [key]: value };
    }
    
    this.filterTimeout = setTimeout(() => {
      this.filterTimeout = null;
      this.filterChanged.emit({ ...this.filters });
    }, 400);
  }

  /**
   * ردیف‌ها به ترتیب نمایش: بدون `groupBy` همان `data` (رفتار قبلی)؛ با آن، ردیف‌های
   * هر گروه پشت هم (گروه‌ها به ترتیب نخستین ظهور یا `groupOrder`، درون گروه پایدار).
   */
  get displayRows(): any[] {
    return this.groupBy ? this.ensureGroups().rows : this.data;
  }

  /** گروهی که از ردیف شمارهٔ `index` (در `displayRows`) شروع می‌شود؛ وگرنه null. */
  groupStartAt(index: number): DataTableGroup | null {
    if (!this.groupBy) return null;
    const grp = this.ensureGroups().starts.get(index) ?? null;
    return grp && (!this.groupHeaderWhen || this.groupHeaderWhen(grp.key)) ? grp : null;
  }

  readonly groupRowClass = DATA_TABLE_GROUP_ROW_CLASS;
  readonly groupHeaderClass = DATA_TABLE_GROUP_HEADER_CLASS;

  /** عرض قاب اسکرول جدول (با ResizeObserver)؛ جای `100cqw`، چون container-type پنل‌های fixed فیلتر را می‌بُرید. */
  scrollWrapWidth = 0;
  private scrollWrapObserver?: ResizeObserver;

  @ViewChild('scrollWrap')
  set scrollWrapRef(ref: ElementRef<HTMLElement> | undefined) {
    this.scrollWrapObserver?.disconnect();
    this.scrollWrapObserver = undefined;
    const el = ref?.nativeElement;
    if (!el) return;
    this.scrollWrapWidth = el.clientWidth || 0;
    if (typeof ResizeObserver === 'undefined') return;
    this.scrollWrapObserver = new ResizeObserver(() => {
      const w = el.clientWidth || 0;
      if (w !== this.scrollWrapWidth) {
        this.scrollWrapWidth = w;
        // ResizeObserver در zone.js وصله نشده؛ بدون detectChanges عرض سرگروه به‌روز نمی‌شود.
        if (this.groupBy) this.cdr.detectChanges();
      }
    });
    this.scrollWrapObserver.observe(el);
  }

  get groupHeaderWidth(): string {
    const w = this.scrollWrapWidth;
    return w > 0 ? `calc(${w}px / ${this.zoomScale || 1} - 1.5rem)` : 'calc(100% - 1.5rem)';
  }

  /** پنل fixed فیلتر با اسکرول یا تغییر اندازهٔ پنجره از دکمه جدا می‌شود؛ پس بسته می‌شود. */
  private readonly closeFilterOnViewportChange = (ev: Event): void => {
    if (!this.activeFilterDropdown || this.filterDropdownTop === null) return;
    const t = ev.target as Element | null;
    if (t && typeof t.closest === 'function' && t.closest('[data-filter-panel]')) return;
    this.closeFilterDropdown();
    this.cdr.detectChanges();
  };

  /** گروه‌های باز (با `groupCollapsible`)؛ کلید گروه پس از بارگذاری دوباره هم پایدار است */
  private openGroupKeys = new Set<string | number | null>();

  isGroupOpen(key: string | number | null): boolean {
    return this.openGroupKeys.has(key);
  }

  toggleGroup(key: string | number | null, event?: Event): void {
    event?.stopPropagation();
    if (this.openGroupKeys.has(key)) this.openGroupKeys.delete(key);
    else this.openGroupKeys.add(key);
    // جدول OnPush است و کلیک دکمهٔ سرگروه به‌تنهایی آن را دوباره نمی‌کشد؛ بی این، گروه با کلیک بعدی
    // (مثلاً دکمهٔ یک ردیف) ناگهان بسته یا باز می‌شود و آن کلیک کار خودش را نمی‌کند
    this.cdr.markForCheck();
  }

  /** گروه سرگروه‌داری که ردیف شمارهٔ `index` (در `displayRows`) در آن است؛ وگرنه null */
  private headedGroupOf(index: number): DataTableGroup | null {
    if (!this.groupBy) return null;
    const grp = this.ensureGroups().groupOf[index] ?? null;
    return grp && (!this.groupHeaderWhen || this.groupHeaderWhen(grp.key)) ? grp : null;
  }

  /** ردیف عضو یک گروه سرگروه‌دار (با `groupCollapsible`)؛ رنگ ردیف و خانهٔ چسبان کارها از آن می‌آید */
  isGroupedRow(index: number): boolean {
    return this.groupCollapsible && !!this.headedGroupOf(index);
  }

  /** ردیف در گروه بسته است و دیده نمی‌شود (فقط با `groupCollapsible`) */
  isRowCollapsed(index: number): boolean {
    if (!this.groupCollapsible) return false;
    const grp = this.headedGroupOf(index);
    return !!grp && !this.openGroupKeys.has(grp.key);
  }

  private groupCache: {
    data: any[]; length: number; groupBy: unknown; groupOrder: unknown;
    rows: any[]; starts: Map<number, DataTableGroup>; groupOf: DataTableGroup[];
  } | null = null;

  private ensureGroups(): { rows: any[]; starts: Map<number, DataTableGroup>; groupOf: DataTableGroup[] } {
    const data = this.data || [];
    const c = this.groupCache;
    if (c && c.data === data && c.length === data.length && c.groupBy === this.groupBy && c.groupOrder === this.groupOrder) {
      return c;
    }
    const rows: any[] = [];
    const starts = new Map<number, DataTableGroup>();
    const groupOf: DataTableGroup[] = [];
    for (const g of groupTableRows(data, this.groupBy!, this.groupOrder)) {
      starts.set(rows.length, g);
      rows.push(...g.rows);
      for (let k = 0; k < g.rows.length; k++) groupOf.push(g);
    }
    this.groupCache = { data, length: data.length, groupBy: this.groupBy, groupOrder: this.groupOrder, rows, starts, groupOf };
    return this.groupCache;
  }

  getRowNumber(index: number): number {
    if (this.indexOffset !== null && this.indexOffset !== undefined) {
      return this.indexOffset + index + 1;
    }
    return (this.currentPage - 1) * this.pageSize + index + 1;
  }

  clearAllFilters(emitEvent: boolean = true): void {
    this.cancelPendingFilterEmit();
    this.filters = {};
    this.sort = { key: null, direction: 'asc' };
    this.resetDateDrafts();
    this.customRangeStart = null;
    this.customRangeEnd = null;
    this.globalSearch = '';
    if (emitEvent) {
      this.filtersCleared.emit();
    }
  }

  cycleMasterSelection(event?: Event): void {
    if (event) event.preventDefault();
    if (!this.selectable) return;

    if (this.selectionMode === 'none') {
      // کلیک اول: انتخاب رکوردهای صفحه جاری
      this.selectionMode = 'page';
      const newSet = new Set(this.selectedIds);
      this.data.forEach((row) => newSet.add(this.getRowKey(row)));
      this.selectedIds = newSet;
      this.selectionModeChange.emit('page');
      this.selectionChanged.emit(newSet);
    } else if (this.selectionMode === 'page') {
      // کلیک دوم: انتخاب تمام رکوردهای فیلترشده در کل دیتابیس
      this.selectionMode = 'all';
      const newSet = new Set(this.selectedIds);
      this.data.forEach((row) => newSet.add(this.getRowKey(row)));
      this.selectedIds = newSet;
      this.selectionModeChange.emit('all');
      this.selectionChanged.emit(newSet);
    } else {
      // کلیک سوم: لغو کامل انتخاب‌ها
      this.selectionMode = 'none';
      this.selectedIds = new Set();
      this.selectionModeChange.emit('none');
      this.selectionChanged.emit(this.selectedIds);
    }
  }

  toggleSelectAll(event: Event): void {
    this.cycleMasterSelection(event);
  }

  toggleRowSelection(row: any, event: Event): void {
    const checked = (event.target as HTMLInputElement).checked;
    const newSet = new Set(this.selectedIds);
    if (checked) {
      newSet.add(this.getRowKey(row));
    } else {
      newSet.delete(this.getRowKey(row));
      if (this.selectionMode === 'all') {
        this.selectionMode = 'page';
        this.selectionModeChange.emit('page');
      }
    }
    this.selectedIds = newSet;
    this.selectionChanged.emit(newSet);
  }

  isRowSelected(row: any): boolean {
    // در حالت «همهٔ موارد فیلترشده» ردیف‌های صفحه‌های بعدی هم انتخاب‌شده دیده می‌شوند.
    return this.selectionMode === 'all' || this.selectedIds.has(this.getRowKey(row));
  }

  goToPage(page: number): void {
    if (page < 1 || page > this.totalPages) return;
    this.currentPage = page;
    this.pageChanged.emit({ page, pageSize: this.pageSize });
  }

  // ══════════════════════════════════════════════════
  //  Inline Editing & History
  // ══════════════════════════════════════════════════

  isEditing(row: any, field: string): boolean {
    if (!this.editingCell) return false;
    return this.editingCell.row === row && this.editingCell.field === field;
  }

  private lastClickOffset = -1;

  startEditing(row: any, field: string, event?: MouseEvent) {
    this.editingCell = { row, field };
    
    this.lastClickOffset = -1;
    if (event) {
      if ((document as any).caretRangeFromPoint) {
        const range = (document as any).caretRangeFromPoint(event.clientX, event.clientY);
        if (range) this.lastClickOffset = range.startOffset;
      } else if ((document as any).caretPositionFromPoint) {
        const pos = (document as any).caretPositionFromPoint(event.clientX, event.clientY);
        if (pos) this.lastClickOffset = pos.offset;
      }
    }
  }

  cancelEditing() {
    this.isCancelling = true;
    this.editingCell = null;
    setTimeout(() => this.isCancelling = false, 100);
  }

  handleKeyDown(event: KeyboardEvent, row: any, field: string, input: HTMLInputElement) {
    if (event.key === 'Escape') {
      this.cancelEditing();
      return;
    }
    
    let rowDelta = 0;
    let colDelta = 0;

    if (event.key === 'Enter') {
      rowDelta = event.shiftKey ? -1 : 1;
    } else if (event.key === 'ArrowDown') {
      rowDelta = 1;
      event.preventDefault();
    } else if (event.key === 'ArrowUp') {
      rowDelta = -1;
      event.preventDefault();
    } else if (event.key === 'Tab') {
      colDelta = event.shiftKey ? -1 : 1;
      event.preventDefault();
    }

    if (rowDelta !== 0 || colDelta !== 0) {
      this.moveToAfterCommit = { rowDelta, colDelta };
      input.blur();
    }
  }

  moveFocus(currentRow: any, currentField: string, rowDelta: number, colDelta: number) {
    const rows = this.displayRows;
    let rowIdx = rows.findIndex(r => r === currentRow);
    if (rowIdx === -1) return;

    const editableCols = this.columns.filter(c => c.editable && this.isColumnVisible(c.key));
    if (editableCols.length === 0) return;

    let colIdx = editableCols.findIndex(c => c.key === currentField);
    if (colIdx === -1) colIdx = 0;

    if (colDelta !== 0) {
      colIdx += colDelta;
      if (colIdx >= editableCols.length) {
        colIdx = 0;
        rowIdx += 1;
      } else if (colIdx < 0) {
        colIdx = editableCols.length - 1;
        rowIdx -= 1;
      }
    } else if (rowDelta !== 0) {
      rowIdx += rowDelta;
    }

    if (rowIdx < 0 || rowIdx >= rows.length) return;

    const nextRow = rows[rowIdx];
    const nextField = editableCols[colIdx].key;

    this.selectAllOnFocus = true;
    this.startEditing(nextRow, nextField);
  }

  onEditCommit(row: any, field: string, newVal: any) {
    if (this.isCancelling) return;
    
    if (this.editingCell && this.editingCell.row === row && this.editingCell.field === field) {
      this.editingCell = null;
    }
    
    this.onCellChange(row, field, newVal);

    if (this.moveToAfterCommit) {
      const move = this.moveToAfterCommit;
      this.moveToAfterCommit = null;
      this.moveFocus(row, field, move.rowDelta, move.colDelta);
    }
  }

  getTrackByKey(row: any): string {
    return row[this.trackByKey]?.toString() || JSON.stringify(row);
  }

  getCellValue(row: any, field: string) {
    return row[field];
  }

  onCellChange(row: any, field: string, newVal: any) {
    const oldVal = row[field];
    if (oldVal == newVal) return;
    
    if (this.historyIndex < this.editHistory.length - 1) {
      this.editHistory = this.editHistory.slice(0, this.historyIndex + 1);
    }
    
    this.editHistory.push({ row, field, oldVal, newVal });
    this.historyIndex++;
    
    this.applyEdit(row, field, newVal);
  }

  private applyEdit(row: any, field: string, value: any) {
    row[field] = value;
    this.pendingChanges.add(row);
    this.editDraft?.touch();
  }

  undo() {
    if (this.historyIndex >= 0) {
      const edit = this.editHistory[this.historyIndex];
      this.applyEdit(edit.row, edit.field, edit.oldVal);
      this.historyIndex--;
      
      if (this.historyIndex === -1) {
        this.pendingChanges.clear();
        this.isConfirming = false;
      }
    }
  }

  redo() {
    if (this.historyIndex < this.editHistory.length - 1) {
      this.historyIndex++;
      const edit = this.editHistory[this.historyIndex];
      this.applyEdit(edit.row, edit.field, edit.newVal);
    }
  }

  showConfirm() {
    this.isConfirming = true;
  }

  cancelUpdate() {
    this.isConfirming = false;
  }

  revertAll() {
    while (this.historyIndex >= 0) {
      this.undo();
    }
    this.editHistory = [];
    this.historyIndex = -1;
    this.pendingChanges.clear();
    this.isConfirming = false;
    this.isRevertConfirming = false;
    // «لغو تغییرات» = دور ریختن همه، ویرایش‌های هنوز ننشستهٔ پیش‌نویس هم
    this.draftCarry.clear();
    this.editDraft?.touch();
  }

  showRevertConfirm() {
    this.isRevertConfirming = true;
  }

  cancelRevert() {
    this.isRevertConfirming = false;
  }

  confirmRevertAll() {
    this.revertAll();
  }

  confirmUpdate() {
    const changedRows = Array.from(this.pendingChanges);
    // تا پاسخ سرور (bulkUpdateSaved / bulkUpdateFailed) ویرایش‌های فرستاده‌شده در پیش‌نویس دستگاه می‌مانند
    if (this.editDraft) this.awaitingSave = this.pendingEditsSnapshot();
    this.bulkUpdate.emit(changedRows);
    this.isConfirming = false;
    this.pendingChanges.clear();
    this.editHistory = [];
    this.historyIndex = -1;
    if (this.editDraft) {
      this.editDraft.touch();
      this.editDraft.saveNow();
    }
  }
}
