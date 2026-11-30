import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  EventEmitter,
  Input,
  OnChanges,
  OnDestroy,
  OnInit,
  Output,
  SimpleChanges,
  inject,
} from '@angular/core';
import { Router } from '@angular/router';
import { Subject, Subscription } from 'rxjs';
import { takeUntil } from 'rxjs/operators';
import { WebSocketService } from '../../../../../core/http/websocket.service';
import { NetworkStatusService } from '../../../../../core/services/network-status.service';
import { faDigits } from '../../../../../core/utils/date-utils';
import { faNumber } from '../../../../../core/utils/fa-number';
import { ActionButtonComponent } from '../../../../../shared/components/action-button/action-button.component';
import {
  DataTableComponent,
  PageEvent,
  SortState,
  TableColumnDirective,
} from '../../../../../shared/components/data-table/data-table.component';
import { ToastService } from '../../../../../shared/components/toast/toast.component';
import { ExternalLinkDirective } from '../../../../../shared/directives/external-link.directive';
import { OnlineOnlyDirective } from '../../../../../shared/directives/online-only.directive';
import { SvgIconDirective } from '../../../../../shared/icons/svg-icon.directive';
import { FaNumberPipe } from '../../../../../shared/pipes/fa-number.pipe';
import { PersianDatePipe } from '../../../../../shared/pipes/persian-date.pipe';
import { CompanyArchiveApiService } from '../../../../../core/api/company-archive-api.service';
import {
  ArchiveDocument,
  ArchiveLevelFilter,
  ArchiveListParams,
} from '../../../../../core/models/company-archive.model';
import {
  ARCHIVE_EXPIRY_LABELS,
  ARCHIVE_TEXTS,
  archiveLevelText,
} from '../../../../../core/models/company-archive.texts';
import { expiryChipClass } from '../archive-helpers';

export type ArchiveListView = 'documents' | 'deleted' | 'superseded';

const PAGE_SIZE = 25;

const SORTABLE_FIELDS: ReadonlySet<string> = new Set([
  'title',
  'doc_number',
  'document_type',
  'issue_date',
  'expiry_date',
  'version',
  'created_at',
]);

/**
 * فهرست مشترک مدارک بایگانی شرکت با جدول استاندارد (`app-data-table`)،
 * مرتب‌سازی و صفحه‌بندی سروری، نمای موبایل و تازه‌سازی زنده.
 */
@Component({
  selector: 'app-archive-document-list',
  standalone: true,
  imports: [
    DataTableComponent,
    TableColumnDirective,
    SvgIconDirective,
    ExternalLinkDirective,
    ActionButtonComponent,
    OnlineOnlyDirective,
    PersianDatePipe,
    FaNumberPipe,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block min-w-0' },
  templateUrl: './archive-document-list.html',
})
export class ArchiveDocumentListComponent implements OnInit, OnChanges, OnDestroy {
  @Input() companyId: number | null = null;
  @Input() view: ArchiveListView = 'documents';
  @Input() level: ArchiveLevelFilter = 'all';
  @Input() projectId: number | null = null;
  @Input() sectionId: number | null = null;
  @Input() expiry: '' | 'expiring_soon' | 'expired' = '';
  @Input() canWrite = false;
  @Input() storageKey = 'archive-documents';

  @Output() countChange = new EventEmitter<number>();

  private readonly archiveApi = inject(CompanyArchiveApiService);
  private readonly router = inject(Router, { optional: true });
  private readonly toast = inject(ToastService, { optional: true });
  private readonly ws = inject(WebSocketService, { optional: true });
  private readonly networkStatus =
    inject(NetworkStatusService, { optional: true }) ?? NetworkStatusService.getInstance();
  private readonly cdr = inject(ChangeDetectorRef);

  private readonly destroy$ = new Subject<void>();
  private loadSub: Subscription | null = null;

  readonly texts = ARCHIVE_TEXTS;
  readonly pageSize = PAGE_SIZE;

  rows: ArchiveDocument[] = [];
  totalCount = 0;
  page = 1;
  search = '';
  ordering = '';
  sortState: SortState = { key: null, direction: 'asc' };
  tableFilters: Record<string, string> = {};
  isLoading = false;
  errorMessage: string | null = null;
  restoringId: number | null = null;

  get isOffline(): boolean {
    return !this.networkStatus.isOnline;
  }

  ngOnInit(): void {
    this.networkStatus.state$.pipe(takeUntil(this.destroy$)).subscribe(() => {
      this.cdr.markForCheck();
    });
    this.setupLiveRefresh();
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (
      changes['companyId'] ||
      changes['view'] ||
      changes['level'] ||
      changes['projectId'] ||
      changes['sectionId'] ||
      changes['expiry']
    ) {
      this.page = 1;
      this.loadDocuments();
    }
  }

  ngOnDestroy(): void {
    this.loadSub?.unsubscribe();
    this.destroy$.next();
    this.destroy$.complete();
  }

  reload(silent = false): void {
    this.loadDocuments(silent);
  }

  onSortChanged(state: SortState): void {
    if (!state.key || !SORTABLE_FIELDS.has(state.key)) {
      this.sortState = { key: null, direction: 'asc' };
      this.ordering = '';
    } else {
      this.sortState = { key: state.key, direction: state.direction };
      this.ordering = state.direction === 'desc' ? `-${state.key}` : state.key;
    }
    this.page = 1;
    this.loadDocuments();
  }

  onFilterChanged(filters: Record<string, string>): void {
    this.tableFilters = filters;
    const nextSearch = (filters['title'] ?? '').trim();
    if (nextSearch === this.search) {
      return;
    }
    this.search = nextSearch;
    this.page = 1;
    this.loadDocuments();
  }

  onFiltersCleared(): void {
    this.tableFilters = {};
    this.search = '';
    this.sortState = { key: null, direction: 'asc' };
    this.ordering = '';
    this.page = 1;
    this.loadDocuments();
  }

  onPageChanged(event: PageEvent): void {
    this.page = event.page;
    this.loadDocuments();
  }

  onRowClick(row: ArchiveDocument): void {
    this.openDetails(row);
  }

  openDetails(row: ArchiveDocument): void {
    if (row._offlinePending) {
      return;
    }
    const company = row.company ?? this.companyId;
    void this.router?.navigate(['/app/archive', row.id], {
      queryParams: company ? { company } : undefined,
    });
  }

  restoreDocument(row: ArchiveDocument): void {
    if (row._offlinePending || !this.canWrite || this.view !== 'deleted' || this.restoringId === row.id) {
      return;
    }
    this.restoringId = row.id;
    this.cdr.markForCheck();
    this.archiveApi
      .restore(row.id)
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: () => {
          this.restoringId = null;
          this.toast?.success('مدرک با موفقیت برگردانده شد.');
          this.loadDocuments();
        },
        error: () => {
          this.restoringId = null;
          this.toast?.error('خطا در برگرداندن مدرک.');
          this.cdr.markForCheck();
        },
      });
  }

  fileUrl(row: ArchiveDocument): string | null {
    const url = row.file_url || row.file;
    return url ? url : null;
  }

  levelText(row: ArchiveDocument): string {
    return archiveLevelText(row);
  }

  formatShamsiDate(value: string | null | undefined): string {
    return faDigits(value);
  }

  expiryChipText(row: ArchiveDocument): string {
    const label = ARCHIVE_EXPIRY_LABELS[row.expiry_status] ?? ARCHIVE_EXPIRY_LABELS.permanent;
    if (
      row.expiry_status === 'expiring_soon' &&
      row.days_until_expiry !== null &&
      row.days_until_expiry !== undefined
    ) {
      return `${label} (${faNumber(row.days_until_expiry, { useGrouping: false })} روز)`;
    }
    return label;
  }

  readonly expiryChipClass = expiryChipClass;

  private setupLiveRefresh(): void {
    this.ws?.notifications$?.pipe(takeUntil(this.destroy$)).subscribe((msg) => {
      if (msg?.type_str !== 'org_structure_updated' || msg.entity_type !== 'company_document') return;
      if (msg.client_tab_id && msg.client_tab_id === this.ws?.tabId) return;
      const targetCompanyId = msg.company_id;
      if (this.companyId && (!targetCompanyId || targetCompanyId === this.companyId)) {
        this.loadDocuments(true);
      }
    });

    this.ws?.liveRefresh$?.()?.pipe(takeUntil(this.destroy$)).subscribe(() => {
      if (this.companyId) {
        this.loadDocuments(true);
      }
    });
  }

  private loadDocuments(silent = false): void {
    this.loadSub?.unsubscribe();
    this.loadSub = null;

    if (!this.companyId) {
      this.rows = [];
      this.totalCount = 0;
      this.isLoading = false;
      this.errorMessage = null;
      this.cdr.markForCheck();
      return;
    }

    const activeCompanyId = this.companyId;
    if (!silent) {
      this.isLoading = true;
    }
    this.errorMessage = null;
    this.cdr.markForCheck();

    const params: ArchiveListParams = {
      company_id: activeCompanyId,
      level: this.level,
      page: this.page,
      page_size: PAGE_SIZE,
    };
    if (this.projectId !== null && this.projectId !== undefined) {
      params.project_id = this.projectId;
    }
    if (this.sectionId !== null && this.sectionId !== undefined) {
      params.section_id = this.sectionId;
    }
    if (this.expiry) {
      params.expiry = this.expiry;
    }
    if (this.view === 'superseded') {
      params.include_superseded = 'only';
    } else if (this.view === 'deleted') {
      params.deleted = true;
    }
    if (this.search) {
      params.search = this.search;
    }
    if (this.ordering) {
      params.ordering = this.ordering;
    }

    this.loadSub = this.archiveApi
      .list(params)
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (res) => {
          if (activeCompanyId !== this.companyId) return;
          this.isLoading = false;
          const results = Array.isArray(res) ? res : (res?.results ?? []);
          const count = Array.isArray(res) ? res.length : (res?.count ?? results.length);
          this.rows = results;
          this.totalCount = count;
          this.countChange.emit(count);
          this.cdr.markForCheck();
        },
        error: () => {
          if (activeCompanyId !== this.companyId) return;
          this.isLoading = false;
          this.errorMessage = 'دریافت مدارک بایگانی انجام نشد.';
          this.cdr.markForCheck();
        },
      });
  }
}
