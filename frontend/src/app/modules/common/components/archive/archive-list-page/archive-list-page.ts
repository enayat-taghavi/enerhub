import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  OnDestroy,
  OnInit,
  ViewChild,
  inject,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Params, Router } from '@angular/router';
import { Subject, Subscription } from 'rxjs';
import { skip, takeUntil } from 'rxjs/operators';
import { Company, OrgProject, OrgProjectSection } from '../../../../../core/models/company.model';
import { ActiveCompanyService } from '../../../../../core/services/active-company.service';
import { ActionButtonComponent } from '../../../../../shared/components/action-button/action-button.component';
import { CommandCenterComponent } from '../../../../../shared/components/command-center/command-center.component';
import { TabBarComponent, TabDef } from '../../../../../shared/components/tab-bar/tab-bar.component';
import { SvgIconDirective } from '../../../../../shared/icons/svg-icon.directive';
import { FaNumberPipe } from '../../../../../shared/pipes/fa-number.pipe';
import { CompanyArchiveApiService } from '../../../../../core/api/company-archive-api.service';
import {
  ArchiveLevelFilter,
} from '../../../../../core/models/company-archive.model';
import {
  ARCHIVE_LEVEL_FILTERS,
  ARCHIVE_LEVEL_LABELS,
  ARCHIVE_TEXTS,
} from '../../../../../core/models/company-archive.texts';
import {
  archiveReadableCompanies,
  archiveSectionLevel,
  resolveArchiveCompanyId,
} from '../archive-access';
import {
  ArchiveDocumentListComponent,
  ArchiveListView,
} from '../archive-document-list/archive-document-list';

function parsePositiveInt(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
}

/**
 * صفحهٔ جامع «بایگانی» در مسیر هستهٔ `/app/archive` با نوار فرمان چسبان، زیرتب‌ها،
 * فیلترهای شرکت/سطح/پروژه/بخش/نزدیک انقضا و جدول مشترک `app-archive-document-list`.
 */
@Component({
  selector: 'app-archive-list-page',
  standalone: true,
  imports: [
    FormsModule,
    CommandCenterComponent,
    TabBarComponent,
    ActionButtonComponent,
    SvgIconDirective,
    FaNumberPipe,
    ArchiveDocumentListComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block min-w-0' },
  templateUrl: './archive-list-page.html',
})
export class ArchiveListPageComponent implements OnInit, OnDestroy {
  @ViewChild(ArchiveDocumentListComponent) private documentList?: ArchiveDocumentListComponent;

  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly activeCompanyService = inject(ActiveCompanyService);
  private readonly archiveApi = inject(CompanyArchiveApiService);
  private readonly cdr = inject(ChangeDetectorRef);

  private readonly destroy$ = new Subject<void>();
  private projectsSub: Subscription | null = null;
  private sectionsSub: Subscription | null = null;
  private expiringSub: Subscription | null = null;

  private latestQueryParams: Params = {};
  private queryParamsReady = false;
  private loadedProjectsCompanyId: number | null = null;
  private loadedSectionsKey: string | null = null;
  private loadedExpiringCompanyId: number | null = null;

  readonly texts = ARCHIVE_TEXTS;
  readonly levelFilters = ARCHIVE_LEVEL_FILTERS;
  readonly levelLabels = ARCHIVE_LEVEL_LABELS;

  private readonly readTabs: TabDef[] = [
    {
      id: 'documents',
      label: ARCHIVE_TEXTS.documentsTab,
      title: ARCHIVE_TEXTS.documentsTab,
      icon: 'file-text',
    },
    {
      id: 'superseded',
      label: ARCHIVE_TEXTS.supersededTab,
      title: ARCHIVE_TEXTS.supersededTab,
      icon: 'clock',
    },
  ];

  private readonly writeTabs: TabDef[] = [
    {
      id: 'documents',
      label: ARCHIVE_TEXTS.documentsTab,
      title: ARCHIVE_TEXTS.documentsTab,
      icon: 'file-text',
    },
    {
      id: 'deleted',
      label: ARCHIVE_TEXTS.deletedTab,
      title: ARCHIVE_TEXTS.deletedTab,
      icon: 'trash-2',
    },
    {
      id: 'superseded',
      label: ARCHIVE_TEXTS.supersededTab,
      title: ARCHIVE_TEXTS.supersededTab,
      icon: 'clock',
    },
  ];

  readableCompanies: Company[] = [];
  companyId: number | null = null;
  canWrite = false;
  tabs: TabDef[] = this.readTabs;

  activeTab: ArchiveListView = 'documents';
  level: ArchiveLevelFilter = 'all';
  projectId: number | null = null;
  sectionId: number | null = null;
  expiry: '' | 'expiring_soon' | 'expired' = '';

  projects: OrgProject[] = [];
  sections: OrgProjectSection[] = [];
  projectsFailed = false;
  sectionsFailed = false;
  expiringSoonCount = 0;

  get isListBusy(): boolean {
    return this.documentList?.isLoading ?? false;
  }

  ngOnInit(): void {
    this.route.queryParams.pipe(takeUntil(this.destroy$)).subscribe((qp) => {
      this.latestQueryParams = qp ?? {};
      this.queryParamsReady = true;
      this.applyQueryParams(this.latestQueryParams);
    });

    this.activeCompanyService.activeCompany$
      ?.pipe(skip(1), takeUntil(this.destroy$))
      .subscribe(() => {
        if (this.queryParamsReady) {
          this.applyQueryParams(this.latestQueryParams);
        }
      });
  }

  ngOnDestroy(): void {
    this.projectsSub?.unsubscribe();
    this.sectionsSub?.unsubscribe();
    this.expiringSub?.unsubscribe();
    this.destroy$.next();
    this.destroy$.complete();
  }

  onTabChange(tabId: string): void {
    const nextTab: ArchiveListView =
      tabId === 'deleted' && this.canWrite
        ? 'deleted'
        : tabId === 'superseded'
          ? 'superseded'
          : 'documents';
    if (nextTab === this.activeTab) return;
    this.activeTab = nextTab;
    this.cdr.markForCheck();
    this.updateQueryParams({ tab: nextTab });
  }

  onCompanyChange(value: number | string | null): void {
    const nextCompanyId = parsePositiveInt(value);
    if (!nextCompanyId || nextCompanyId === this.companyId) return;
    this.companyId = nextCompanyId;
    this.refreshAccessState();
    if (this.activeTab === 'deleted' && !this.canWrite) {
      this.activeTab = 'documents';
    }
    this.projectId = null;
    this.sectionId = null;
    this.projects = [];
    this.sections = [];
    this.projectsFailed = false;
    this.sectionsFailed = false;
    this.loadedProjectsCompanyId = null;
    this.loadedSectionsKey = null;
    this.loadedExpiringCompanyId = null;
    this.expiringSoonCount = 0;
    this.syncCompanySideData();
    this.cdr.markForCheck();
    this.updateQueryParams({
      company: nextCompanyId,
      project: null,
      section: null,
      tab: this.activeTab,
    });
  }

  onLevelChange(nextLevel: ArchiveLevelFilter): void {
    if (nextLevel === this.level) return;
    this.level = nextLevel;
    const patch: Params = { level: nextLevel };
    if (nextLevel === 'company') {
      this.projectId = null;
      this.sectionId = null;
      this.sections = [];
      this.loadedSectionsKey = null;
      patch['project'] = null;
      patch['section'] = null;
    } else if (nextLevel === 'project') {
      this.sectionId = null;
      patch['section'] = null;
    } else {
      this.syncSectionsIfNeeded();
    }
    this.syncProjectsIfNeeded();
    this.cdr.markForCheck();
    this.updateQueryParams(patch);
  }

  onProjectChange(value: number | string | null): void {
    const nextProjectId = parsePositiveInt(value);
    if (nextProjectId === this.projectId) return;
    this.projectId = nextProjectId;
    this.sectionId = null;
    this.sections = [];
    this.sectionsFailed = false;
    this.loadedSectionsKey = null;
    this.syncSectionsIfNeeded();
    this.cdr.markForCheck();
    this.updateQueryParams({ project: nextProjectId, section: null });
  }

  onSectionChange(value: number | string | null): void {
    const nextSectionId = parsePositiveInt(value);
    if (nextSectionId === this.sectionId) return;
    this.sectionId = nextSectionId;
    this.cdr.markForCheck();
    this.updateQueryParams({ section: nextSectionId });
  }

  toggleExpiringSoon(): void {
    this.expiry = this.expiry === 'expiring_soon' ? '' : 'expiring_soon';
    this.cdr.markForCheck();
    this.updateQueryParams({ expiry: this.expiry || null });
  }

  goToNewDocument(): void {
    if (!this.companyId || !this.canWrite) return;
    const queryParams: Params = {
      company: this.companyId,
    };
    if (this.level !== 'all') {
      queryParams['level'] = this.level;
    }
    if (this.projectId && this.level !== 'company') {
      queryParams['project'] = this.projectId;
    }
    if (this.sectionId && (this.level === 'section' || this.level === 'all')) {
      queryParams['section'] = this.sectionId;
    }
    void this.router.navigate(['/app/archive/new'], { queryParams });
  }

  goToTypes(): void {
    if (!this.companyId) return;
    void this.router.navigate(['/app/archive/types'], {
      queryParams: { company: this.companyId },
    });
  }

  refreshList(): void {
    if (!this.companyId) return;
    this.documentList?.reload();
    this.loadExpiringSoonCount(this.companyId, true);
  }

  private applyQueryParams(qp: Params): void {
    const requestedCompany = parsePositiveInt(qp['company']);
    this.readableCompanies = archiveReadableCompanies(this.activeCompanyService);
    const resolvedCompanyId = resolveArchiveCompanyId(this.activeCompanyService, requestedCompany);
    const companyChanged = resolvedCompanyId !== this.companyId;
    this.companyId = resolvedCompanyId;
    this.refreshAccessState();

    const rawLevel = qp['level'];
    const validLevel: ArchiveLevelFilter =
      typeof rawLevel === 'string' && ARCHIVE_LEVEL_FILTERS.includes(rawLevel as ArchiveLevelFilter)
        ? (rawLevel as ArchiveLevelFilter)
        : 'all';
    this.level = validLevel;

    const rawTab = qp['tab'];
    this.activeTab =
      rawTab === 'deleted' && this.canWrite
        ? 'deleted'
        : rawTab === 'superseded'
          ? 'superseded'
          : 'documents';

    this.projectId = validLevel === 'company' ? null : parsePositiveInt(qp['project']);
    this.sectionId =
      (validLevel === 'section' || validLevel === 'all') && this.projectId
        ? parsePositiveInt(qp['section'])
        : null;

    const rawExpiry = qp['expiry'];
    this.expiry = rawExpiry === 'expiring_soon' || rawExpiry === 'expired' ? rawExpiry : '';

    if (!this.companyId) {
      this.projects = [];
      this.sections = [];
      this.projectsFailed = false;
      this.sectionsFailed = false;
      this.loadedProjectsCompanyId = null;
      this.loadedSectionsKey = null;
      this.loadedExpiringCompanyId = null;
      this.expiringSoonCount = 0;
      this.cdr.markForCheck();
      return;
    }

    if (companyChanged) {
      this.projects = [];
      this.sections = [];
      this.projectsFailed = false;
      this.sectionsFailed = false;
      this.loadedProjectsCompanyId = null;
      this.loadedSectionsKey = null;
      this.loadedExpiringCompanyId = null;
      this.expiringSoonCount = 0;
    }

    this.syncCompanySideData();
    this.cdr.markForCheck();
  }

  private refreshAccessState(): void {
    this.readableCompanies = archiveReadableCompanies(this.activeCompanyService);
    this.canWrite = archiveSectionLevel(this.activeCompanyService, this.companyId) === 'write';
    this.tabs = this.canWrite ? this.writeTabs : this.readTabs;
  }

  private syncCompanySideData(): void {
    if (!this.companyId) return;
    this.loadExpiringSoonCount(this.companyId);
    this.syncProjectsIfNeeded();
    this.syncSectionsIfNeeded();
  }

  private syncProjectsIfNeeded(): void {
    if (!this.companyId || this.level === 'company') return;
    if (this.loadedProjectsCompanyId === this.companyId) return;
    const targetCompanyId = this.companyId;
    this.loadedProjectsCompanyId = targetCompanyId;
    this.projectsSub?.unsubscribe();
    this.projectsSub = this.archiveApi
      .getProjects({ is_active: true }, targetCompanyId)
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (res) => {
          if (targetCompanyId !== this.companyId) return;
          const items = Array.isArray(res) ? res : ((res as { results?: OrgProject[] })?.results ?? []);
          this.projects = items;
          this.projectsFailed = false;
          this.cdr.markForCheck();
        },
        error: () => {
          if (targetCompanyId !== this.companyId) return;
          this.projects = [];
          this.sections = [];
          this.projectsFailed = true;
          this.cdr.markForCheck();
        },
      });
  }

  private syncSectionsIfNeeded(): void {
    if (!this.companyId || !this.projectId || (this.level !== 'section' && this.level !== 'all')) {
      this.sections = [];
      this.loadedSectionsKey = null;
      return;
    }
    const key = `${this.companyId}:${this.projectId}`;
    if (this.loadedSectionsKey === key) return;
    const targetCompanyId = this.companyId;
    const targetProjectId = this.projectId;
    this.loadedSectionsKey = key;
    this.sectionsSub?.unsubscribe();
    this.sectionsSub = this.archiveApi
      .getSections({ project_id: targetProjectId }, targetCompanyId)
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (res) => {
          if (targetCompanyId !== this.companyId || targetProjectId !== this.projectId) return;
          const items = Array.isArray(res)
            ? res
            : ((res as { results?: OrgProjectSection[] })?.results ?? []);
          this.sections = items;
          this.sectionsFailed = false;
          this.cdr.markForCheck();
        },
        error: () => {
          if (targetCompanyId !== this.companyId || targetProjectId !== this.projectId) return;
          this.sections = [];
          this.sectionsFailed = true;
          this.cdr.markForCheck();
        },
      });
  }

  private loadExpiringSoonCount(targetCompanyId: number, force = false): void {
    if (!force && this.loadedExpiringCompanyId === targetCompanyId) return;
    this.loadedExpiringCompanyId = targetCompanyId;
    this.expiringSub?.unsubscribe();
    this.expiringSub = this.archiveApi
      .list({
        company_id: targetCompanyId,
        expiry: 'expiring_soon',
        page_size: 1,
      })
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (res) => {
          if (targetCompanyId !== this.companyId) return;
          this.expiringSoonCount = Array.isArray(res) ? res.length : (res?.count ?? 0);
          this.cdr.markForCheck();
        },
        error: () => {
          if (targetCompanyId !== this.companyId) return;
          this.expiringSoonCount = 0;
          this.cdr.markForCheck();
        },
      });
  }

  private updateQueryParams(queryParams: Params): void {
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams,
      queryParamsHandling: 'merge',
      replaceUrl: true,
    });
  }
}
