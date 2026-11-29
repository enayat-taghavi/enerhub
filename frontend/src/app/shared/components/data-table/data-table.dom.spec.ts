// @vitest-environment jsdom
import '@angular/compiler';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ComponentFixture, TestBed, getTestBed } from '@angular/core/testing';
import { BrowserTestingModule, platformBrowserTesting } from '@angular/platform-browser/testing';
import { By } from '@angular/platform-browser';
import { Component, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { Subject, of, throwError } from 'rxjs';
import { provideRouter } from '@angular/router';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';

import { DataTableComponent, TableColumnDirective, SortState, PageEvent } from './data-table.component';
import { TableViewApiService, TableViewState } from '../../../core/api/table-view-api.service';
import { AuthService } from '../../../core/auth/auth.service';
import {
  clearAllTableViewStates, readTableViewState, tableViewStateKey, writeTableViewState,
} from '../../../core/utils/table-view-memory';

/** تایپ یک تاریخ شمسی کامل در خانهٔ `app-date-input` (همان مسیر انتخاب از تقویم برای مدل) */
function dtPickDate(host: Element, shamsi: string): void {
  const input = host.querySelector('input[type="text"]') as HTMLInputElement;
  input.value = shamsi;
  input.dispatchEvent(new Event('input'));
}

function createStorageMock() {
  let store: Record<string, string> = {};
  return {
    getItem: (key: string) => store[key] ?? null,
    setItem: (key: string, val: string) => { store[key] = String(val); },
    removeItem: (key: string) => { delete store[key]; },
    clear: () => { store = {}; },
    get length() { return Object.keys(store).length; },
    key: (i: number) => Object.keys(store)[i] || null,
  };
}

const mockStorage = createStorageMock();
try {
  Object.defineProperty(globalThis, 'localStorage', {
    value: mockStorage,
    writable: true,
    configurable: true,
  });
} catch {}
try {
  Object.defineProperty(window, 'localStorage', {
    value: mockStorage,
    writable: true,
    configurable: true,
  });
} catch {}

try {
  getTestBed().initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
} catch {}

@Component({
  standalone: true,
  imports: [CommonModule, DataTableComponent, TableColumnDirective],
  template: `
    <app-data-table
      [data]="data()"
      [totalCount]="totalCount()"
      [pageSize]="pageSize()"
      [currentPage]="currentPage()"
      [emptyMessage]="emptyMessage()"
      [isLoading]="isLoading()"
      [selectable]="selectable()"
      [showRowNumber]="showRowNumber()"
      [showHeader]="showHeader()"
      [showFilters]="showFilters()"
      [showPagination]="showPagination()"
      [showColumnToggle]="showColumnToggle()"
      [selectedIds]="selectedIds()"
      [selectionMode]="selectionMode()"
      [visibleColumns]="visibleColumns()"
      [filters]="filters()"
      [globalSearch]="globalSearch()"
      [stickyActions]="stickyActions()"
      [errorMessage]="errorMessage()"
      [isOffline]="isOffline()"
      (sortChanged)="onSortChanged($event)"
      (filterChanged)="onFilterChanged($event)"
      (searchChanged)="onSearchChanged($event)"
      (pageChanged)="onPageChanged($event)"
      (selectionChanged)="onSelectionChanged($event)"
      (rowClick)="onRowClick($event)"
      (retry)="onRetry()"
    >
      <ng-template appTableCol="id" label="شناسه" [sortable]="true" let-value="value" let-row="row">
        <span class="cell-id">{{ value }}</span>
      </ng-template>

      <ng-template appTableCol="title" label="عنوان کالا" [sortable]="true" filterType="text" let-value="value">
        <span class="cell-title">{{ value }}</span>
      </ng-template>

      <ng-template appTableCol="category" label="دسته‌بندی" [sortable]="false" let-value="value">
        <span class="cell-cat">{{ value }}</span>
      </ng-template>
    </app-data-table>
  `,
})
class TestHostComponent {
  data = signal<any[]>([
    { id: 1, title: 'کالای اول', category: 'ابزار' },
    { id: 2, title: 'کالای دوم', category: 'تجهیزات' },
    { id: 3, title: 'کالای سوم', category: 'قطعات' },
  ]);
  totalCount = signal(3);
  pageSize = signal(20);
  currentPage = signal(1);
  emptyMessage = signal('موردی یافت نشد');
  isLoading = signal(false);
  selectable = signal(false);
  showRowNumber = signal(false);
  showHeader = signal(true);
  showFilters = signal(true);
  showPagination = signal(true);
  showColumnToggle = signal(false);
  selectedIds = signal(new Set<any>());
  selectionMode = signal<'none' | 'page' | 'all'>('none');
  visibleColumns = signal<string[] | null>(null);
  filters = signal<Record<string, string>>({});
  globalSearch = signal('');

  stickyActions = signal(false);
  errorMessage = signal<string | null>(null);
  isOffline = signal(false);
  retryCount = 0;

  lastSort: SortState | null = null;
  lastFilter: Record<string, string> | null = null;
  lastSearch: string | null = null;
  lastPage: PageEvent | null = null;
  lastSelection: Set<any> | null = null;
  lastRowClick: any = null;

  onSortChanged(sort: SortState) { this.lastSort = sort; }
  onFilterChanged(f: Record<string, string>) { this.lastFilter = f; }
  onSearchChanged(s: string) { this.lastSearch = s; }
  onPageChanged(p: PageEvent) { this.lastPage = p; }
  onSelectionChanged(s: Set<any>) { this.lastSelection = s; }
  onRowClick(row: any) { this.lastRowClick = row; }
  onRetry() { this.retryCount++; }
}

@Component({
  standalone: true,
  imports: [CommonModule, DataTableComponent, TableColumnDirective],
  template: `
    <app-data-table
      [data]="data()"
      [hasActions]="hasActions()"
      [stickyActions]="stickyActions()"
      [showFilters]="showFilters()"
    >
      <ng-template appTableCol="id" label="شناسه" let-value="value">
        <span>{{ value }}</span>
      </ng-template>
      <ng-template #rowActions let-row let-i="index">
        <button class="test-row-action" [attr.data-id]="row.id">عملیات {{ i }}</button>
      </ng-template>
      <ng-template #rowExtra let-row>
        <span class="test-row-extra">اکسترا {{ row.id }}</span>
      </ng-template>
    </app-data-table>
  `,
})
class RowTemplatesHostComponent {
  data = signal<any[]>([
    { id: 1, title: 'کالای اول' },
    { id: 2, title: 'کالای دوم' },
    { id: 3, title: 'کالای سوم' },
  ]);
  hasActions = signal(false);
  stickyActions = signal(false);
  showFilters = signal(true);
}

@Component({
  standalone: true,
  imports: [CommonModule, DataTableComponent, TableColumnDirective],
  template: `
    <app-data-table
      [data]="data()"
      [hasActions]="false"
    >
      <ng-template appTableCol="id" label="شناسه" let-value="value">
        <span>{{ value }}</span>
      </ng-template>
      <ng-template #rowExtra let-row>
        <span class="test-extra-only">فقط اکسترا {{ row.id }}</span>
      </ng-template>
    </app-data-table>
  `,
})
class RowExtraOnlyHostComponent {
  data = signal<any[]>([{ id: 1 }, { id: 2 }]);
}

@Component({
  standalone: true,
  imports: [CommonModule, DataTableComponent, TableColumnDirective],
  template: `
    <app-data-table
      [data]="data()"
      [selectable]="selectable()"
      [showRowNumber]="showRowNumber()"
      [isLoading]="isLoading()"
      [errorMessage]="errorMessage()"
      [isOffline]="isOffline()"
      [emptyMessage]="emptyMessage()"
      (rowClick)="lastRowClick = $event"
      (retry)="retryCount = retryCount + 1"
    >
      <ng-template appTableCol="id" label="شناسه" let-value="value">
        <span>{{ value }}</span>
      </ng-template>
      <ng-template #mobileCard let-row let-i="index" let-selected="selected">
        <div class="test-mobile-card">کارت {{ row.id }} - انتخاب: {{ selected }}</div>
      </ng-template>
      <ng-template #rowActions let-row>
        <button type="button" class="test-mobile-action">ویرایش</button>
      </ng-template>
      <ng-template #rowExtra let-row>
        <span class="test-mobile-extra">قفل</span>
      </ng-template>
    </app-data-table>
  `,
})
class MobileCardHostComponent {
  data = signal<any[]>([
    { id: 1, title: 'کالای اول' },
    { id: 2, title: 'کالای دوم' },
  ]);
  selectable = signal(true);
  showRowNumber = signal(true);
  isLoading = signal(false);
  errorMessage = signal<string | null>(null);
  isOffline = signal(false);
  emptyMessage = signal('موردی یافت نشد');
  lastRowClick: any = null;
  retryCount = 0;
}

@Component({
  standalone: true,
  imports: [CommonModule, DataTableComponent, TableColumnDirective],
  template: `
    <app-data-table [data]="data()">
      <ng-template appTableCol="id" label="شناسه" let-value="value">
        <span>{{ value }}</span>
      </ng-template>
      <ng-template #mobileCard let-row>
        <div class="test-plain-mobile-card">کارت {{ row.id }}</div>
      </ng-template>
    </app-data-table>
  `,
})
class MobilePlainCardHostComponent {
  data = signal<any[]>([
    { id: 1, _offlinePending: true },
    { id: 2, _offlinePending: false },
  ]);
}

@Component({
  standalone: true,
  imports: [CommonModule, DataTableComponent, TableColumnDirective],
  template: `
    <app-data-table [data]="data()" storageKey="spec_more">
      <ng-template appTableCol="id" label="شناسه" let-value="value">
        <span>{{ value }}</span>
      </ng-template>
      <ng-template #mobileCard let-row>
        <div class="test-more-card">کارت {{ row.id }}</div>
      </ng-template>
      <ng-template #mobileMore let-row>
        <div class="test-more-body">جزئیات {{ row.id }}</div>
      </ng-template>
    </app-data-table>
  `,
})
class MobileMoreHostComponent {
  data = signal<any[]>([{ id: 1 }, { id: 2 }]);
}

@Component({
  standalone: true,
  imports: [CommonModule, DataTableComponent, TableColumnDirective],
  template: `
    <app-data-table [data]="data()" [sort]="sort()">
      <ng-template appTableCol="id" label="شناسه" [sortable]="true" let-value="value">
        <span>{{ value }}</span>
      </ng-template>
      <ng-template appTableCol="title" label="عنوان" [sortable]="true" let-value="value">
        <span>{{ value }}</span>
      </ng-template>
    </app-data-table>
  `,
})
class ControlledSortHostComponent {
  data = signal<any[]>([{ id: 1, title: 'الف' }]);
  sort = signal<SortState>({ key: 'id', direction: 'desc' });
}

@Component({
  standalone: true,
  imports: [CommonModule, DataTableComponent, TableColumnDirective],
  template: `
    <app-data-table [data]="data()">
      <div table-notice class="test-notice-content">هشدار کپی محلی</div>
      <ng-template appTableCol="id" label="شناسه" let-value="value">
        <span>{{ value }}</span>
      </ng-template>
    </app-data-table>
  `,
})
class NoticeHostComponent {
  data = signal<any[]>([{ id: 1 }]);
}

@Component({
  standalone: true,
  imports: [CommonModule, DataTableComponent, TableColumnDirective],
  template: `
    <app-data-table
      [data]="data()"
      [multiExpand]="multiExpand()"
      (rowClick)="rowClicks.push($event)"
      (rowExpandedChange)="expandChanges.push($event)"
    >
      <ng-template appTableCol="name" label="نام" let-value="value">
        <span class="cell-name">{{ value }}</span>
      </ng-template>
      <ng-template #rowDetail let-row let-index="index">
        <div class="row-detail-content">جزئیات: {{ row.name }} (#{{ index }})</div>
      </ng-template>
    </app-data-table>
  `,
})
class ExpandableHostComponent {
  data = signal<any[]>([
    { id: 1, name: 'ردیف اول' },
    { id: 2, name: 'ردیف دوم' },
  ]);
  multiExpand = signal(false);
  rowClicks: any[] = [];
  expandChanges: { row: any; expanded: boolean }[] = [];
}

@Component({
  standalone: true,
  imports: [CommonModule, DataTableComponent, TableColumnDirective],
  template: `
    <app-data-table
      [data]="data()"
      [selectable]="selectable()"
      [showRowNumber]="showRowNumber()"
      [hasActions]="hasActions()"
      [visibleColumns]="visibleColumns()"
      [footerLabel]="footerLabel()"
    >
      <ng-template appTableCol="item" label="عنوان" let-value="value">
        <span>{{ value }}</span>
      </ng-template>
      <ng-template appTableCol="qty" label="تعداد" [footer]="1500" let-value="value">
        <span>{{ value | number }}</span>
      </ng-template>
      <ng-template appTableCol="status" label="وضعیت" [footer]="'معتبر'" let-value="value">
        <span>{{ value }}</span>
      </ng-template>
    </app-data-table>
  `,
})
class FooterHostComponent {
  data = signal<any[]>([{ id: 1, item: 'آیتم اول', qty: 1500, status: 'فعال' }]);
  selectable = signal(false);
  showRowNumber = signal(false);
  hasActions = signal(false);
  visibleColumns = signal<string[] | null>(null);
  footerLabel = signal('جمع کل');
}

@Component({
  standalone: true,
  imports: [CommonModule, DataTableComponent, TableColumnDirective],
  template: `
    <app-data-table
      [data]="data()"
      [storageKey]="storageKey()"
      [tableName]="tableName()"
      [sort]="sort()"
      [showColumnToggle]="true"
      (visibleColumnsChanged)="visibleColsEvents.push($event)"
      (sortChanged)="sortEvents.push($event)"
    >
      <ng-template appTableCol="name" label="نام" [sortable]="true" let-value="value">
        <span>{{ value }}</span>
      </ng-template>
      <ng-template appTableCol="code" label="کد" let-value="value">
        <span>{{ value }}</span>
      </ng-template>
      <ng-template appTableCol="amount" label="مبلغ" let-value="value">
        <span>{{ value }}</span>
      </ng-template>
    </app-data-table>
  `,
})
class StorageHostComponent {
  data = signal<any[]>([{ id: 1, name: 'آیتم', code: 'A1', amount: 250 }]);
  storageKey = signal('');
  tableName = signal('');
  sort = signal<{ key: string | null; direction: 'asc' | 'desc' }>({ key: null, direction: 'asc' });
  visibleColsEvents: string[][] = [];
  sortEvents: { key: string | null; direction: 'asc' | 'desc' }[] = [];
}

@Component({
  standalone: true,
  imports: [CommonModule, DataTableComponent, TableColumnDirective],
  template: `
    <app-data-table
      [data]="data()"
      [highlightKeys]="highlightKeys()"
      [footerLabel]="footerLabel()"
    >
      <ng-template #mobileCard let-row>
        <div class="m-card">{{ row.name }}</div>
      </ng-template>
      <ng-template #rowDetail let-row>
        <div class="m-detail">جزئیات {{ row.name }}</div>
      </ng-template>
      <ng-template appTableCol="name" label="نام" let-value="value">
        <span>{{ value }}</span>
      </ng-template>
      <ng-template appTableCol="total" label="مبلغ" [footer]="4200" let-value="value">
        <span>{{ value }}</span>
      </ng-template>
    </app-data-table>
  `,
})
class HighlightAndMobile2cHostComponent {
  data = signal<any[]>([
    { id: 1, name: 'اول', total: 1000 },
    { id: 2, name: 'دوم', total: 2000 },
    { id: 3, name: 'سوم', total: 1200 },
  ]);
  highlightKeys = signal<ReadonlySet<any> | null>(new Set([2]));
  footerLabel = signal('جمع کل');
}

@Component({
  standalone: true,
  imports: [CommonModule, DataTableComponent, TableColumnDirective],
  template: `
    <app-data-table
      [data]="data()"
      [trackByKey]="trackByKey()"
      [highlightKeys]="highlightKeys()"
      [selectedIds]="selectedIds()"
      [rowClass]="rowClassFn()"
      [stickyActions]="stickyActions()"
      [hasActions]="hasActions()"
    >
      <ng-template #mobileCard let-row>
        <div class="hl-m-card">{{ row.name }}</div>
      </ng-template>
      <ng-template #rowActions let-row>
        <button type="button" class="hl-action-btn">عملیات</button>
      </ng-template>
      <ng-template appTableCol="name" label="نام" [editable]="true" let-value="value">
        <span>{{ value }}</span>
      </ng-template>
    </app-data-table>
  `,
})
class HighlightPriorityHostComponent {
  data = signal<any[]>([
    { id: 1, code: 'C1', name: 'اول', _offlinePending: true },
    { id: 2, code: 'C2', name: 'دوم' },
    { _offlineId: 'off-3', name: 'سوم' },
  ]);
  trackByKey = signal('id');
  highlightKeys = signal<ReadonlySet<any> | null>(new Set());
  selectedIds = signal<Set<any>>(new Set());
  rowClassFn = signal<(r: any) => string>(() => '');
  stickyActions = signal(true);
  hasActions = signal(true);
}

@Component({
  standalone: true,
  imports: [CommonModule, DataTableComponent, TableColumnDirective],
  template: `
    <app-data-table
      [data]="data()"
      [storageKey]="storageKey()"
      [tableName]="tableName()"
      [visibleColumns]="visibleColumns()"
      [showColumnToggle]="true"
      (visibleColumnsChanged)="onVisibleColsChanged($event)"
    >
      <ng-template appTableCol="name" label="نام" let-value="value">
        <span>{{ value }}</span>
      </ng-template>
      <ng-template appTableCol="code" label="کد" let-value="value">
        <span>{{ value }}</span>
      </ng-template>
      <ng-template appTableCol="amount" label="مبلغ" let-value="value">
        <span>{{ value }}</span>
      </ng-template>
    </app-data-table>
  `,
})
class StorageSubsetHostComponent {
  data = signal<any[]>([{ id: 1, name: 'آیتم', code: 'A1', amount: 250 }]);
  storageKey = signal('');
  tableName = signal('');
  visibleColumns = signal<string[] | null>(['name', 'amount']);
  twoWaySync = false;
  visibleColsEvents: string[][] = [];

  onVisibleColsChanged(cols: string[]) {
    this.visibleColsEvents.push(cols);
    if (this.twoWaySync) {
      this.visibleColumns.set(cols);
    }
  }
}

@Component({
  standalone: true,
  imports: [CommonModule, DataTableComponent, TableColumnDirective],
  template: `
    <app-data-table
      [data]="data()"
      [footerLabel]="footerLabel()"
    >
      <ng-template #mobileCard let-row>
        <div class="f-mobile">{{ row.name }}</div>
      </ng-template>
      <ng-template appTableCol="name" label="نام" [footer]="nameFooter()" let-value="value">
        <span>{{ value }}</span>
      </ng-template>
      <ng-template appTableCol="amount" label="مبلغ" [footer]="amountFooter()" let-value="value">
        <span>{{ value }}</span>
      </ng-template>
    </app-data-table>
  `,
})
class FooterEdgeCasesHostComponent {
  data = signal<any[]>([{ id: 1, name: 'تست', amount: 0 }]);
  footerLabel = signal('جمع کل');
  nameFooter = signal<string | number | null>(null);
  amountFooter = signal<string | number | null>(0);
}

@Component({
  standalone: true,
  imports: [CommonModule, DataTableComponent, TableColumnDirective],
  template: `
    <app-data-table
      [data]="data()"
      [selectable]="selectable()"
      [showRowNumber]="showRowNumber()"
      [visibleColumns]="visibleColumns()"
      [multiExpand]="multiExpand()"
      (rowClick)="rowClicks.push($event)"
      (rowExpandedChange)="expandChanges.push($event)"
    >
      <ng-template #mobileCard let-row>
        <div class="exp-m-card">{{ row.name }}</div>
      </ng-template>
      <ng-template appTableCol="name" label="نام" let-value="value">
        <span class="cell-name">{{ value }}</span>
      </ng-template>
      <ng-template appTableCol="code" label="کد" let-value="value">
        <span class="cell-code">{{ value }}</span>
      </ng-template>
      <ng-template #rowActions let-row>
        <button type="button" class="exp-custom-action">حذف</button>
      </ng-template>
      <ng-template #rowDetail let-row let-index="index">
        <div class="row-detail-content">جزئیات: {{ row.name }}</div>
      </ng-template>
    </app-data-table>
  `,
})
class ExpandableEdgeHostComponent {
  data = signal<any[]>([
    { id: 1, name: 'ردیف اول', code: 'A' },
    { id: 2, name: 'ردیف دوم', code: 'B' },
  ]);
  selectable = signal(true);
  showRowNumber = signal(true);
  visibleColumns = signal<string[] | null>(['name']);
  multiExpand = signal(false);
  rowClicks: any[] = [];
  expandChanges: { row: any; expanded: boolean }[] = [];
}

@Component({
  standalone: true,
  imports: [CommonModule, DataTableComponent, TableColumnDirective],
  template: `
    <app-data-table
      [data]="data()"
      [pageSize]="pageSize()"
      [currentPage]="currentPage()"
      [showRowNumber]="showRowNumber()"
      [indexOffset]="indexOffset()"
      [filters]="filters()"
      [showFilterChips]="showFilterChips()"
      (filterChanged)="onFilterChanged($event)"
    >
      <ng-template
        appTableCol="amount"
        label="مبلغ"
        filterType="range"
        [filterMinKey]="rangeMinKey()"
        [filterMaxKey]="rangeMaxKey()"
        let-value="value"
      >
        <span>{{ value }}</span>
      </ng-template>
      <ng-template
        appTableCol="date"
        label="تاریخ"
        filterType="date_range"
        [filterMinKey]="dateMinKey()"
        [filterMaxKey]="dateMaxKey()"
        [dateRangeValue]="dateRangeValue()"
        let-value="value"
      >
        <span>{{ value }}</span>
      </ng-template>
      <ng-template
        appTableCol="status"
        label="وضعیت"
        filterType="checkbox"
        [filterOptions]="statusOptions()"
        let-value="value"
      >
        <span>{{ value }}</span>
      </ng-template>
      <ng-template
        appTableCol="payee"
        label="طرف‌حساب"
        filterType="checkbox_text"
        [filterOptions]="payeeOptions()"
        let-value="value"
      >
        <span>{{ value }}</span>
      </ng-template>
      <ng-template appTableCol="note" label="یادداشت" filterType="text" let-value="value">
        <span>{{ value }}</span>
      </ng-template>
      <ng-template appTableCol="qty" label="تعداد" filterType="number" let-value="value">
        <span>{{ value }}</span>
      </ng-template>
      <ng-template
        appTableCol="created"
        label="ایجاد"
        filterType="date"
        [filterMinKey]="createdMinKey()"
        [filterMaxKey]="createdMaxKey()"
        let-value="value"
      >
        <span>{{ value }}</span>
      </ng-template>
      @if (showLateRange()) {
        <ng-template appTableCol="late" label="دیرهنگام" filterType="range" let-value="value">
          <span>{{ value }}</span>
        </ng-template>
      }
    </app-data-table>
  `,
})
class Session3aHostComponent {
  data = signal<any[]>([
    { id: 1, amount: 100, date: '1405/01/10', status: 'approved', payee: 'علی' },
    { id: 2, amount: 250, date: '1405/01/12', status: 'pending', payee: 'رضا' },
  ]);
  pageSize = signal(20);
  currentPage = signal(1);
  showRowNumber = signal(false);
  indexOffset = signal<number | null>(null);
  filters = signal<Record<string, string>>({});
  rangeMinKey = signal('');
  rangeMaxKey = signal('');
  dateMinKey = signal('');
  dateMaxKey = signal('');
  dateRangeValue = signal<'iso' | 'shamsi'>('iso');
  createdMinKey = signal('');
  createdMaxKey = signal('');
  showFilterChips = signal(true);
  showLateRange = signal(false);
  statusOptions = signal<{ label: string; value: string }[]>([
    { label: 'در انتظار', value: 'pending' },
    { label: 'تایید شده', value: 'approved' },
  ]);
  payeeOptions = signal<{ label: string; value: string }[]>([
    { label: 'علی', value: 'علی' },
    { label: 'رضا', value: 'رضا' },
  ]);
  filterEvents: Record<string, string>[] = [];

  onFilterChanged(f: Record<string, string>) {
    this.filterEvents.push(f);
  }
}

@Component({
  standalone: true,
  imports: [CommonModule, DataTableComponent, TableColumnDirective],
  template: `
    <app-data-table
      [data]="data()"
      [showRowNumber]="true"
      [indexOffset]="indexOffset()"
    >
      <ng-template appTableCol="title" label="عنوان" let-value="value">
        <span>{{ value }}</span>
      </ng-template>
      <ng-template #mobileCard let-row>
        <div class="s3a-mobile-card">{{ row.title }}</div>
      </ng-template>
    </app-data-table>
  `,
})
class Session3aMobileOffsetHostComponent {
  data = signal<any[]>([
    { id: 1, title: 'اول' },
    { id: 2, title: 'دوم' },
  ]);
  indexOffset = signal<number | null>(20);
}

describe('DataTableComponent DOM Suite', () => {
  let fixture: ComponentFixture<TestHostComponent>;
  let host: TestHostComponent;
  let element: HTMLElement;
  let mockTableViewApi: any;

  beforeEach(async () => {
    mockTableViewApi = {
      getAll: vi.fn().mockReturnValue(of([])),
      create: vi.fn().mockReturnValue(of({})),
      delete: vi.fn().mockReturnValue(of(undefined)),
      setLastSelected: vi.fn().mockReturnValue(of({ status: 'ok', message: '' })),
    };

    await TestBed.configureTestingModule({
      imports: [
        TestHostComponent,
        RowTemplatesHostComponent,
        RowExtraOnlyHostComponent,
        MobileCardHostComponent,
        MobilePlainCardHostComponent,
        MobileMoreHostComponent,
        ControlledSortHostComponent,
        NoticeHostComponent,
        ExpandableHostComponent,
        FooterHostComponent,
        StorageHostComponent,
        HighlightAndMobile2cHostComponent,
        HighlightPriorityHostComponent,
        StorageSubsetHostComponent,
        FooterEdgeCasesHostComponent,
        ExpandableEdgeHostComponent,
        Session3aHostComponent,
        Session3aMobileOffsetHostComponent,
        FrameAlignHostComponent,
        GroupHostComponent,
        GroupPlainHostComponent,
      ],
      providers: [
        provideRouter([]),
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: TableViewApiService, useValue: mockTableViewApi },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(TestHostComponent);
    host = fixture.componentInstance;
    element = fixture.nativeElement;
    fixture.detectChanges();
  });

  afterEach(() => {
    vi.useRealTimers();
    TestBed.resetTestingModule();
  });

  it('renders one tbody tr per data row and the header labels of the columns', () => {
    const rows = element.querySelectorAll('tbody tr');
    expect(rows.length).toBe(3);

    const headers = Array.from(element.querySelectorAll('thead tr:first-child th')).map(th => th.textContent?.trim());
    expect(headers.some(h => h?.includes('شناسه'))).toBe(true);
    expect(headers.some(h => h?.includes('عنوان کالا'))).toBe(true);
    expect(headers.some(h => h?.includes('دسته‌بندی'))).toBe(true);

    const firstRowTitle = rows[0].querySelector('.cell-title');
    expect(firstRowTitle?.textContent?.trim()).toBe('کالای اول');
  });

  it('shows emptyMessage when data is empty and isLoading is false', () => {
    host.data.set([]);
    host.isLoading.set(false);
    host.emptyMessage.set('هیچ رکوردی یافت نشد');
    fixture.detectChanges();

    const emptyRow = element.querySelector('tbody tr');
    expect(emptyRow).toBeTruthy();
    expect(emptyRow?.textContent).toContain('هیچ رکوردی یافت نشد');
  });

  it('shows the loading state when isLoading is true', () => {
    host.data.set([]);
    host.isLoading.set(true);
    fixture.detectChanges();

    const emptyRow = element.querySelector('tbody tr');
    expect(emptyRow).toBeTruthy();
    expect(emptyRow?.textContent).toContain('در حال بارگذاری...');
  });

  it('clicking a sortable header emits sortChanged with the column key, a second click flips the direction', () => {
    const sortButtons = Array.from(element.querySelectorAll('thead tr:first-child th button')) as HTMLButtonElement[];
    // The first column 'id' has a sort button
    expect(sortButtons.length).toBeGreaterThan(0);
    const idSortBtn = sortButtons[0];

    idSortBtn.click();
    fixture.detectChanges();
    expect(host.lastSort).toEqual({ key: 'id', direction: 'asc' });

    idSortBtn.click();
    fixture.detectChanges();
    expect(host.lastSort).toEqual({ key: 'id', direction: 'desc' });
  });

  it('typing in a column text filter emits filterChanged with that column key', () => {
    vi.useFakeTimers();

    const filterInputs = element.querySelectorAll('thead tr:nth-child(2) th input[type="text"]') as NodeListOf<HTMLInputElement>;
    expect(filterInputs.length).toBeGreaterThan(1);

    // Filter input for 'title' is the second input
    const titleFilterInput = filterInputs[1];
    titleFilterInput.value = 'آچار';
    titleFilterInput.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    vi.advanceTimersByTime(500);
    fixture.detectChanges();

    expect(host.lastFilter).toEqual({ title: 'آچار' });
  });

  it('the global search emits searchChanged', () => {
    vi.useFakeTimers();

    const globalSearchInput = element.querySelector('input[placeholder*="جستجو"]') as HTMLInputElement;
    expect(globalSearchInput).toBeTruthy();

    globalSearchInput.value = 'تست سرچ';
    globalSearchInput.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    vi.advanceTimersByTime(500);
    fixture.detectChanges();

    expect(host.lastSearch).toBe('تست سرچ');
  });

  it('pagination: with totalCount 45 and pageSize 20, clicking the next-page button emits pageChanged with page 2, and the previous-page button is disabled on page 1', () => {
    host.totalCount.set(45);
    host.pageSize.set(20);
    host.currentPage.set(1);
    fixture.detectChanges();

    const prevButton = element.querySelector('button[aria-label="صفحه قبل"]') as HTMLButtonElement;
    const nextButton = element.querySelector('button[aria-label="صفحه بعد"]') as HTMLButtonElement;

    expect(prevButton).toBeTruthy();
    expect(nextButton).toBeTruthy();
    expect(prevButton.disabled).toBe(true);
    expect(nextButton.disabled).toBe(false);

    nextButton.click();
    fixture.detectChanges();

    expect(host.lastPage).toEqual({ page: 2, pageSize: 20 });
  });

  it('the row number column appears only when showRowNumber is true', () => {
    host.showRowNumber.set(false);
    fixture.detectChanges();

    let headers = Array.from(element.querySelectorAll('thead tr:first-child th')).map(th => th.textContent?.trim());
    expect(headers.includes('ردیف')).toBe(false);

    host.showRowNumber.set(true);
    fixture.detectChanges();

    headers = Array.from(element.querySelectorAll('thead tr:first-child th')).map(th => th.textContent?.trim());
    expect(headers.includes('ردیف')).toBe(true);

    const firstRowCell = element.querySelector('tbody tr td:first-child');
    expect(firstRowCell?.textContent?.trim()).toBe('1');
  });

  it('selection: with selectable true, ticking a row checkbox emits selectionChanged containing that row id', () => {
    host.selectable.set(true);
    fixture.detectChanges();

    const rowCheckboxes = element.querySelectorAll('tbody tr td input[type="checkbox"]') as NodeListOf<HTMLInputElement>;
    expect(rowCheckboxes.length).toBe(3);

    const firstRowCheckbox = rowCheckboxes[0];
    firstRowCheckbox.checked = true;
    firstRowCheckbox.dispatchEvent(new Event('change'));
    fixture.detectChanges();

    expect(host.lastSelection).toBeTruthy();
    expect(host.lastSelection?.has(1)).toBe(true);
  });

  it('column toggle: with showColumnToggle true, hiding a column removes its header', () => {
    host.showColumnToggle.set(true);
    fixture.detectChanges();

    const hideButtons = Array.from(element.querySelectorAll('button[aria-label="مخفی کردن ستون"]')) as HTMLButtonElement[];
    expect(hideButtons.length).toBe(3);

    // Hide the category column (last column)
    hideButtons[2].click();
    fixture.detectChanges();

    const headers = Array.from(element.querySelectorAll('thead tr:first-child th')).map(th => th.textContent?.trim());
    expect(headers.some(h => h?.includes('دسته‌بندی'))).toBe(false);
  });

  it('zoom in sets the table zoom style above 1', () => {
    const zoomInBtn = element.querySelector('button[aria-label="بزرگ‌نمایی (Zoom In)"]') as HTMLButtonElement;
    expect(zoomInBtn).toBeTruthy();

    zoomInBtn.click();
    fixture.detectChanges();

    const table = element.querySelector('table') as HTMLTableElement;
    expect(table).toBeTruthy();
    const zoomVal = parseFloat(table.style.zoom || '1');
    expect(zoomVal).toBeGreaterThan(1);
  });

  it('a row with _offlinePending: true shows app-offline-pending-badge', () => {
    host.data.set([
      { id: 10, title: 'کالای آفلاین', category: 'تست', _offlinePending: true },
      { id: 11, title: 'کالای آنلاین', category: 'تست', _offlinePending: false },
    ]);
    fixture.detectChanges();

    const rows = element.querySelectorAll('tbody tr');
    expect(rows.length).toBe(2);

    const badgeInRow0 = rows[0].querySelector('app-offline-pending-badge');
    expect(badgeInRow0).toBeTruthy();

    const badgeInRow1 = rows[1].querySelector('app-offline-pending-badge');
    expect(badgeInRow1).toBeNull();
  });

  it('rowClick is emitted when a row is clicked', () => {
    const rows = element.querySelectorAll('tbody tr');
    const secondRow = rows[1] as HTMLElement;

    secondRow.click();
    fixture.detectChanges();

    expect(host.lastRowClick).toEqual(host.data()[1]);
  });

  it('rowActions renders once per row', () => {
    const rowFixture = TestBed.createComponent(RowTemplatesHostComponent);
    rowFixture.detectChanges();
    const actionBtns = rowFixture.nativeElement.querySelectorAll('.test-row-action');
    expect(actionBtns.length).toBe(3);
    expect(actionBtns[0].textContent).toContain('عملیات 0');
    expect(actionBtns[0].getAttribute('data-id')).toBe('1');
    expect(actionBtns[1].textContent).toContain('عملیات 1');
    expect(actionBtns[2].textContent).toContain('عملیات 2');
  });

  it('rowExtra renders in each row', () => {
    const rowFixture = TestBed.createComponent(RowTemplatesHostComponent);
    rowFixture.detectChanges();
    const extras = rowFixture.nativeElement.querySelectorAll('.test-row-extra');
    expect(extras.length).toBe(3);
    expect(extras[0].textContent).toContain('اکسترا 1');
    expect(extras[1].textContent).toContain('اکسترا 2');
    expect(extras[2].textContent).toContain('اکسترا 3');
  });

  it('the actions column appears with rowActions while hasActions is false', () => {
    const rowFixture = TestBed.createComponent(RowTemplatesHostComponent);
    rowFixture.componentInstance.hasActions.set(false);
    rowFixture.detectChanges();
    const headers = Array.from(rowFixture.nativeElement.querySelectorAll('thead tr:first-child th')).map((th: any) => th.textContent?.trim());
    expect(headers.includes('عملیات')).toBe(true);

    const bodyRows = rowFixture.nativeElement.querySelectorAll('tbody tr');
    expect(bodyRows.length).toBe(3);
    const lastCellInRow0 = bodyRows[0].querySelector('td:last-child');
    expect(lastCellInRow0?.querySelector('.test-row-action')).toBeTruthy();
  });

  it('stickyActions adds sticky to the three actions cells', () => {
    const rowFixture = TestBed.createComponent(RowTemplatesHostComponent);
    rowFixture.componentInstance.stickyActions.set(false);
    rowFixture.detectChanges();

    let headerActionsTh = rowFixture.nativeElement.querySelector('thead tr:first-child th:last-child') as HTMLElement;
    let filterActionsTh = rowFixture.nativeElement.querySelector('thead tr:nth-child(2) th:last-child') as HTMLElement;
    let bodyActionsTd = rowFixture.nativeElement.querySelector('tbody tr td:last-child') as HTMLElement;

    expect(headerActionsTh.classList.contains('sticky')).toBe(false);
    expect(filterActionsTh.classList.contains('sticky')).toBe(false);
    expect(bodyActionsTd.classList.contains('sticky')).toBe(false);

    rowFixture.componentInstance.stickyActions.set(true);
    rowFixture.detectChanges();

    headerActionsTh = rowFixture.nativeElement.querySelector('thead tr:first-child th:last-child') as HTMLElement;
    filterActionsTh = rowFixture.nativeElement.querySelector('thead tr:nth-child(2) th:last-child') as HTMLElement;
    bodyActionsTd = rowFixture.nativeElement.querySelector('tbody tr td:last-child') as HTMLElement;

    expect(headerActionsTh.classList.contains('sticky')).toBe(true);
    expect(headerActionsTh.classList.contains('left-0')).toBe(true);
    expect(headerActionsTh.classList.contains('z-10')).toBe(true);
    expect(headerActionsTh.classList.contains('bg-surface-muted')).toBe(true);

    expect(filterActionsTh.classList.contains('sticky')).toBe(true);
    expect(filterActionsTh.classList.contains('left-0')).toBe(true);
    expect(filterActionsTh.classList.contains('z-10')).toBe(true);
    expect(filterActionsTh.classList.contains('bg-surface-muted')).toBe(true);

    expect(bodyActionsTd.classList.contains('sticky')).toBe(true);
    expect(bodyActionsTd.classList.contains('left-0')).toBe(true);
    expect(bodyActionsTd.classList.contains('z-10')).toBe(true);
    expect(bodyActionsTd.classList.contains('bg-surface')).toBe(true);
  });

  it('mobileCard renders the ul with md:hidden and one li per row and wraps the table in hidden md:block', () => {
    const mobileFixture = TestBed.createComponent(MobileCardHostComponent);
    mobileFixture.detectChanges();
    const el = mobileFixture.nativeElement as HTMLElement;

    const ul = el.querySelector('ul.md\\:hidden');
    expect(ul).toBeTruthy();
    expect(ul?.classList.contains('divide-y')).toBe(true);
    expect(ul?.classList.contains('divide-line')).toBe(true);

    const lis = ul?.querySelectorAll('li');
    expect(lis?.length).toBe(2);

    expect(lis![0].querySelector('.test-mobile-card')?.textContent).toContain('کارت 1');
    expect(lis![0].querySelector('.test-mobile-action')?.textContent).toContain('ویرایش');
    expect(lis![0].querySelector('.test-mobile-extra')?.textContent).toContain('قفل');
    expect(lis![0].querySelector('input[type="checkbox"]')).toBeTruthy();
    expect(lis![0].textContent).toContain('1');

    const wrapper = el.querySelector('div.hidden.md\\:block');
    expect(wrapper).toBeTruthy();
    expect(wrapper?.querySelector('table')).toBeTruthy();
  });

  it('mobileMore: per-row «بیشتر», global open/close all, remembered with storageKey', () => {
    localStorage.removeItem('dt:spec_more:mobileMore');
    const fx = TestBed.createComponent(MobileMoreHostComponent);
    fx.detectChanges();
    const el = fx.nativeElement as HTMLElement;
    const cards = () => Array.from(el.querySelectorAll('ul.md\\:hidden > li')) as HTMLElement[];
    const bodies = () => el.querySelectorAll('.test-more-body').length;
    expect(bodies()).toBe(0);
    // سه‌نقطه کنار آخرین خط کارت است، نه در ردیف جدای پایین کارت
    expect(cards()[0].querySelector('[data-table-inline-buttons] button[data-table-more]')).not.toBeNull();
    expect(cards()[0].querySelector('.border-t.pt-2.flex-wrap')).toBeNull();

    (cards()[1].querySelector('button[data-table-more]') as HTMLButtonElement).click();
    fx.detectChanges();
    expect(cards()[1].querySelector('.test-more-body')?.textContent).toContain('جزئیات 2');
    expect(bodies()).toBe(1);

    const all = el.querySelector('[data-table-more-all] button') as HTMLButtonElement;
    all.click();
    fx.detectChanges();
    expect(bodies()).toBe(2);
    expect(all.getAttribute('aria-pressed')).toBe('true');
    expect(localStorage.getItem('dt:spec_more:mobileMore')).toBe('1');

    // بستن یک ردیف وقتی همه باز است
    (cards()[0].querySelector('button[data-table-more]') as HTMLButtonElement).click();
    fx.detectChanges();
    expect(bodies()).toBe(1);

    const fx2 = TestBed.createComponent(MobileMoreHostComponent);
    fx2.detectChanges();
    expect((fx2.nativeElement as HTMLElement).querySelectorAll('.test-more-body').length).toBe(2);
    localStorage.removeItem('dt:spec_more:mobileMore');
  });

  it('without mobileCard there is no such ul', () => {
    const ul = element.querySelector('ul.md\\:hidden');
    expect(ul).toBeNull();

    const wrapper = element.querySelector('div.hidden.md\\:block');
    expect(wrapper).toBeNull();
  });

  it('errorMessage shows the alert and the retry button emits retry', () => {
    host.data.set([]);
    host.isLoading.set(false);
    host.errorMessage.set('خطا در بارگذاری اطلاعات');
    fixture.detectChanges();

    const alert = element.querySelector('[role="alert"]');
    expect(alert).toBeTruthy();
    expect(alert?.textContent).toContain('خطا در بارگذاری اطلاعات');

    const icon = alert?.querySelector('svg[appIcon="alert-triangle"]');
    expect(icon).toBeTruthy();

    const retryBtn = alert?.querySelector('button[appAction="refresh"]') as HTMLButtonElement;
    expect(retryBtn).toBeTruthy();
    expect(retryBtn.textContent).toContain('تلاش دوباره');

    expect(host.retryCount).toBe(0);
    retryBtn.click();
    fixture.detectChanges();
    expect(host.retryCount).toBe(1);
  });

  it('the offline line appears only with isOffline', () => {
    host.data.set([]);
    host.isLoading.set(false);
    host.errorMessage.set('خطا در اتصال');
    host.isOffline.set(false);
    fixture.detectChanges();

    const emptyOfflineText = 'دستگاه آفلاین است؛ پس از برقراری اتصال دوباره تلاش کنید.';
    expect(element.textContent).not.toContain(emptyOfflineText);

    host.isOffline.set(true);
    fixture.detectChanges();

    expect(element.textContent).toContain(emptyOfflineText);
  });

  it('shows inline error alert with cached offline notice when errorMessage is set alongside data rows', () => {
    host.isLoading.set(false);
    host.errorMessage.set('خطا در بروزرسانی از سرور');
    host.isOffline.set(true);
    fixture.detectChanges();

    const rows = element.querySelectorAll('tbody tr');
    expect(rows.length).toBe(3);

    const alert = element.querySelector('[role="alert"]');
    expect(alert).toBeTruthy();
    expect(alert?.textContent).toContain('خطا در بروزرسانی از سرور');
    expect(alert?.textContent).toContain('دستگاه آفلاین است؛ داده‌های ذخیره‌شده نمایش داده می‌شوند.');

    const retryBtn = alert?.querySelector('button[appAction="refresh"]') as HTMLButtonElement;
    expect(retryBtn).toBeTruthy();
    retryBtn.click();
    fixture.detectChanges();
    expect(host.retryCount).toBe(1);
  });

  it('rowExtra alone activates the actions column and renders without rowActions', () => {
    const extraFixture = TestBed.createComponent(RowExtraOnlyHostComponent);
    extraFixture.detectChanges();
    const el = extraFixture.nativeElement as HTMLElement;

    const headers = Array.from(el.querySelectorAll('thead tr:first-child th')).map(th => th.textContent?.trim());
    expect(headers.includes('عملیات')).toBe(true);

    const extras = el.querySelectorAll('.test-extra-only');
    expect(extras.length).toBe(2);
    expect(extras[0].textContent).toContain('فقط اکسترا 1');
    expect(extras[1].textContent).toContain('فقط اکسترا 2');
  });

  it('mobileCard displays loading, error with retry, and empty state on mobile when data is empty', () => {
    const mobileFixture = TestBed.createComponent(MobileCardHostComponent);
    const mobileHost = mobileFixture.componentInstance;
    const el = mobileFixture.nativeElement as HTMLElement;

    mobileHost.data.set([]);
    mobileHost.isLoading.set(true);
    mobileFixture.detectChanges();

    expect(el.querySelector('ul.md\\:hidden')).toBeNull();
    let mobileState = el.querySelector('div.md\\:hidden');
    expect(mobileState?.textContent).toContain('در حال بارگذاری...');

    mobileHost.isLoading.set(false);
    mobileHost.errorMessage.set('خطا در بارگذاری موبایل');
    mobileHost.isOffline.set(true);
    mobileFixture.detectChanges();

    mobileState = el.querySelector('div.md\\:hidden');
    const mobileAlert = mobileState?.querySelector('[role="alert"]');
    expect(mobileAlert?.textContent).toContain('خطا در بارگذاری موبایل');
    expect(mobileAlert?.textContent).toContain('دستگاه آفلاین است؛ پس از برقراری اتصال دوباره تلاش کنید.');

    const retryBtn = mobileAlert?.querySelector('button[appAction="refresh"]') as HTMLButtonElement;
    retryBtn.click();
    mobileFixture.detectChanges();
    expect(mobileHost.retryCount).toBe(1);

    mobileHost.errorMessage.set(null);
    mobileHost.emptyMessage.set('کارت خالی است');
    mobileFixture.detectChanges();

    mobileState = el.querySelector('div.md\\:hidden');
    expect(mobileState?.textContent).toContain('کارت خالی است');
  });

  it('mobileCard emits rowClick on card body click, ignores child buttons, and shows offline badge automatically', () => {
    const mobileFixture = TestBed.createComponent(MobileCardHostComponent);
    const mobileHost = mobileFixture.componentInstance;
    mobileFixture.detectChanges();
    const el = mobileFixture.nativeElement as HTMLElement;

    const firstLi = el.querySelector('ul.md\\:hidden li') as HTMLElement;
    const actionBtn = firstLi.querySelector('.test-mobile-action') as HTMLButtonElement;
    actionBtn.click();
    mobileFixture.detectChanges();
    expect(mobileHost.lastRowClick).toBeNull();

    const cardContent = firstLi.querySelector('.test-mobile-card') as HTMLElement;
    cardContent.click();
    mobileFixture.detectChanges();
    expect(mobileHost.lastRowClick).toEqual({ id: 1, title: 'کالای اول' });

    const plainFixture = TestBed.createComponent(MobilePlainCardHostComponent);
    plainFixture.detectChanges();
    const plainLis = plainFixture.nativeElement.querySelectorAll('ul.md\\:hidden li');
    expect(plainLis.length).toBe(2);
    expect(plainLis[0].querySelector('app-offline-pending-badge')).toBeTruthy();
    expect(plainLis[0].classList.contains('bg-sky-50')).toBe(true);
    expect(plainLis[1].querySelector('app-offline-pending-badge')).toBeNull();
  });

  it('a projected [table-notice] element appears above the table', () => {
    const noticeFixture = TestBed.createComponent(NoticeHostComponent);
    noticeFixture.detectChanges();
    const el = noticeFixture.nativeElement as HTMLElement;

    const notice = el.querySelector('.test-notice-content');
    expect(notice).toBeTruthy();
    expect(notice?.textContent).toContain('هشدار کپی محلی');

    const table = el.querySelector('table');
    expect(table).toBeTruthy();

    const pos = notice!.compareDocumentPosition(table!);
    expect(pos & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('aria-sort changes from none to ascending after a header click and supports external sort input', () => {
    const idTh = Array.from(element.querySelectorAll('thead tr:first-child th')).find(th => th.textContent?.includes('شناسه')) as HTMLElement;
    expect(idTh).toBeTruthy();
    expect(idTh.getAttribute('aria-sort')).toBe('none');

    const sortBtn = idTh.querySelector('button') as HTMLButtonElement;
    expect(sortBtn).toBeTruthy();
    expect(sortBtn.getAttribute('aria-label')).toContain('شناسه');

    sortBtn.click();
    fixture.detectChanges();
    expect(idTh.getAttribute('aria-sort')).toBe('ascending');

    sortBtn.click();
    fixture.detectChanges();
    expect(idTh.getAttribute('aria-sort')).toBe('descending');

    const controlledFixture = TestBed.createComponent(ControlledSortHostComponent);
    controlledFixture.detectChanges();
    const cEl = controlledFixture.nativeElement as HTMLElement;
    const cHeaders = Array.from(cEl.querySelectorAll('thead tr:first-child th')) as HTMLElement[];
    expect(cHeaders[0].getAttribute('aria-sort')).toBe('descending');
    expect(cHeaders[1].getAttribute('aria-sort')).toBe('none');
  });

  it('expandable rows: detail row appears after toggle click and disappears after second click', () => {
    const expFixture = TestBed.createComponent(ExpandableHostComponent);
    expFixture.detectChanges();
    const el = expFixture.nativeElement as HTMLElement;

    expect(el.querySelectorAll('tbody tr').length).toBe(2);
    expect(el.querySelector('.row-detail-content')).toBeNull();

    const toggleButtons = Array.from(el.querySelectorAll('tbody button[title="جزئیات"]')) as HTMLButtonElement[];
    expect(toggleButtons.length).toBe(2);

    toggleButtons[0].click();
    expFixture.detectChanges();

    const rowsAfterOpen = Array.from(el.querySelectorAll('tbody tr')) as HTMLTableRowElement[];
    expect(rowsAfterOpen.length).toBe(3);
    const detailCell = rowsAfterOpen[1].querySelector('td');
    expect(detailCell?.getAttribute('colspan')).toBe('2');
    expect(detailCell?.textContent).toContain('جزئیات: ردیف اول (#0)');

    toggleButtons[0].click();
    expFixture.detectChanges();

    expect(el.querySelectorAll('tbody tr').length).toBe(2);
    expect(el.querySelector('.row-detail-content')).toBeNull();
  });

  it('expandable rows: aria-expanded and chevron state follow expanded state', () => {
    const expFixture = TestBed.createComponent(ExpandableHostComponent);
    expFixture.detectChanges();
    const el = expFixture.nativeElement as HTMLElement;
    const btn = el.querySelector('tbody button[title="جزئیات"]') as HTMLButtonElement;

    expect(btn.getAttribute('aria-expanded')).toBe('false');
    expect(btn.getAttribute('aria-label')).toBe('جزئیات');
    const closedSvgHtml = btn.querySelector('svg')?.innerHTML ?? '';

    btn.click();
    expFixture.detectChanges();
    expect(btn.getAttribute('aria-expanded')).toBe('true');
    const openSvgHtml = btn.querySelector('svg')?.innerHTML ?? '';
    expect(openSvgHtml).not.toBe(closedSvgHtml);

    btn.click();
    expFixture.detectChanges();
    expect(btn.getAttribute('aria-expanded')).toBe('false');
    expect(btn.querySelector('svg')?.innerHTML ?? '').toBe(closedSvgHtml);
  });

  it('expandable rows: with multiExpand false opening row 2 closes row 1', () => {
    const expFixture = TestBed.createComponent(ExpandableHostComponent);
    expFixture.detectChanges();
    const el = expFixture.nativeElement as HTMLElement;
    const buttons = Array.from(el.querySelectorAll('tbody button[title="جزئیات"]')) as HTMLButtonElement[];

    buttons[0].click();
    expFixture.detectChanges();
    expect(buttons[0].getAttribute('aria-expanded')).toBe('true');
    expect(buttons[1].getAttribute('aria-expanded')).toBe('false');

    buttons[1].click();
    expFixture.detectChanges();
    expect(buttons[0].getAttribute('aria-expanded')).toBe('false');
    expect(buttons[1].getAttribute('aria-expanded')).toBe('true');
    expect(el.querySelectorAll('.row-detail-content').length).toBe(1);
    expect(el.querySelector('.row-detail-content')?.textContent).toContain('ردیف دوم');
  });

  it('expandable rows: with multiExpand true both rows stay open', () => {
    const expFixture = TestBed.createComponent(ExpandableHostComponent);
    expFixture.componentInstance.multiExpand.set(true);
    expFixture.detectChanges();
    const el = expFixture.nativeElement as HTMLElement;
    const buttons = Array.from(el.querySelectorAll('tbody button[title="جزئیات"]')) as HTMLButtonElement[];

    buttons[0].click();
    buttons[1].click();
    expFixture.detectChanges();

    expect(buttons[0].getAttribute('aria-expanded')).toBe('true');
    expect(buttons[1].getAttribute('aria-expanded')).toBe('true');
    expect(el.querySelectorAll('tbody tr').length).toBe(4);
    expect(el.querySelectorAll('.row-detail-content').length).toBe(2);
  });

  it('expandable rows: toggle click does not emit rowClick', () => {
    const expFixture = TestBed.createComponent(ExpandableHostComponent);
    expFixture.detectChanges();
    const el = expFixture.nativeElement as HTMLElement;
    const btn = el.querySelector('tbody button[title="جزئیات"]') as HTMLButtonElement;

    btn.click();
    expFixture.detectChanges();
    expect(expFixture.componentInstance.rowClicks.length).toBe(0);

    const nameCell = el.querySelector('tbody .cell-name') as HTMLElement;
    nameCell.click();
    expFixture.detectChanges();
    expect(expFixture.componentInstance.rowClicks.length).toBe(1);
  });

  it('expandable rows: emits rowExpandedChange on expand and collapse', () => {
    const expFixture = TestBed.createComponent(ExpandableHostComponent);
    expFixture.detectChanges();
    const el = expFixture.nativeElement as HTMLElement;
    const btn = el.querySelector('tbody button[title="جزئیات"]') as HTMLButtonElement;

    btn.click();
    expFixture.detectChanges();
    btn.click();
    expFixture.detectChanges();

    expect(expFixture.componentInstance.expandChanges).toEqual([
      { row: expFixture.componentInstance.data()[0], expanded: true },
      { row: expFixture.componentInstance.data()[0], expanded: false },
    ]);
  });

  it('footer totals: tfoot is absent when no column defines footer', () => {
    expect(element.querySelector('tfoot')).toBeNull();
  });

  it('footer totals: renders tfoot values, number formatting, and footerLabel in aligned cells', () => {
    const fFixture = TestBed.createComponent(FooterHostComponent);
    fFixture.componentInstance.selectable.set(true);
    fFixture.componentInstance.showRowNumber.set(true);
    fFixture.componentInstance.hasActions.set(true);
    fFixture.detectChanges();
    const el = fFixture.nativeElement as HTMLElement;

    const tfoot = el.querySelector('tfoot') as HTMLElement;
    expect(tfoot).not.toBeNull();
    expect(tfoot.className).toContain('bg-surface-muted');
    expect(tfoot.className).toContain('border-t');
    expect(tfoot.className).toContain('border-line');
    expect(tfoot.className).toContain('font-black');

    const cells = Array.from(tfoot.querySelectorAll('tr td')) as HTMLTableCellElement[];
    expect(cells.length).toBe(6);
    expect(cells[0].textContent?.trim()).toBe('');
    expect(cells[1].textContent?.trim()).toBe('');
    expect(cells[2].textContent?.trim()).toBe('جمع کل');
    expect(cells[3].textContent?.trim()).toBe('1,500');
    expect(cells[4].textContent?.trim()).toBe('معتبر');
    expect(cells[5].textContent?.trim()).toBe('');
  });

  it('footer totals: hidden column footer cell is not rendered and tfoot hides if all footer columns hidden', () => {
    const fFixture = TestBed.createComponent(FooterHostComponent);
    fFixture.componentInstance.visibleColumns.set(['item', 'status']);
    fFixture.detectChanges();
    const el = fFixture.nativeElement as HTMLElement;

    const cells = Array.from(el.querySelectorAll('tfoot tr td')) as HTMLTableCellElement[];
    expect(cells.length).toBe(2);
    expect(cells[0].textContent?.trim()).toBe('جمع کل');
    expect(cells[1].textContent?.trim()).toBe('معتبر');
    expect(el.querySelector('tfoot')?.textContent).not.toContain('1,500');

    fFixture.componentInstance.visibleColumns.set(['item']);
    fFixture.detectChanges();
    expect(el.querySelector('tfoot')).toBeNull();
  });

  it('local view persistence: with storageKey writes and restores zoom and columns, ignores unknown keys and invalid JSON', () => {
    const key = 'spec-2c-persist';
    const badKey = 'spec-2c-bad';
    const unknownKey = 'spec-2c-unknown';
    const srvKey = 'spec-2c-srv';
    try {
      const f1 = TestBed.createComponent(StorageHostComponent);
      f1.componentInstance.storageKey.set(key);
      f1.detectChanges();
      const dt1 = f1.debugElement.children[0].componentInstance as DataTableComponent;
      dt1.zoomIn();
      dt1.toggleColumnVisibility('code');
      f1.detectChanges();

      expect(localStorage.getItem(`dt:${key}:zoom`)).toBe('1.1');
      expect(JSON.parse(localStorage.getItem(`dt:${key}:columns`)!)).toEqual(['name', 'amount']);

      const f2 = TestBed.createComponent(StorageHostComponent);
      f2.componentInstance.storageKey.set(key);
      f2.detectChanges();
      const dt2 = f2.debugElement.children[0].componentInstance as DataTableComponent;
      expect(dt2.zoomScale).toBe(1.1);
      const headers2 = Array.from(
        (f2.nativeElement as HTMLElement).querySelectorAll('thead tr:first-child th')
      ).map(h => h.textContent?.trim());
      expect(headers2).toEqual(['نام', 'مبلغ']);

      localStorage.setItem(`dt:${badKey}:zoom`, 'bad');
      localStorage.setItem(`dt:${badKey}:columns`, '{broken-json');
      const fBad = TestBed.createComponent(StorageHostComponent);
      fBad.componentInstance.storageKey.set(badKey);
      fBad.detectChanges();
      const dtBad = fBad.debugElement.children[0].componentInstance as DataTableComponent;
      expect(dtBad.zoomScale).toBe(1);
      expect(dtBad.columns.map(c => c.key)).toEqual(['name', 'code', 'amount']);

      localStorage.setItem(`dt:${unknownKey}:columns`, JSON.stringify(['amount', 'ghost', 'name']));
      const fUnk = TestBed.createComponent(StorageHostComponent);
      fUnk.componentInstance.storageKey.set(unknownKey);
      fUnk.detectChanges();
      const dtUnk = fUnk.debugElement.children[0].componentInstance as DataTableComponent;
      expect(dtUnk.columns.map(c => c.key)).toEqual(['amount', 'name']);

      mockTableViewApi.getAll.mockReturnValueOnce(
        of([{ id: 9, table_name: 'srv_tbl', view_name: 'V1', columns_state: ['code'], is_last_selected: true }])
      );
      const fSrv = TestBed.createComponent(StorageHostComponent);
      fSrv.componentInstance.storageKey.set(srvKey);
      fSrv.componentInstance.tableName.set('srv_tbl');
      fSrv.detectChanges();
      expect(JSON.parse(localStorage.getItem(`dt:${srvKey}:columns`)!)).toEqual(['code']);
    } finally {
      [key, badKey, unknownKey, srvKey].forEach(k => {
        localStorage.removeItem(`dt:${k}:zoom`);
        localStorage.removeItem(`dt:${k}:columns`);
      });
    }
  });

  it('view memory: sort, filter and search come back on a fresh table with the same storageKey and page; not when shown twice; cleared on logout', async () => {
    const key = 'spec-view-memory';
    const stateKey = tableViewStateKey(key, window.location.pathname);
    sessionStorage.clear();
    const f1 = TestBed.createComponent(StorageHostComponent);
    f1.componentInstance.storageKey.set(key);
    f1.detectChanges();
    await Promise.resolve();
    const dt1 = f1.debugElement.children[0].componentInstance as DataTableComponent;
    dt1.handleSort('name');
    dt1.filterChanged.emit({ code: 'A1', bogus: 'x' });
    dt1.searchChanged.emit('آیتم');
    expect(readTableViewState(stateKey)).toEqual({
      filters: { code: 'A1', bogus: 'x' },
      sort: { key: 'name', direction: 'asc' },
      search: 'آیتم',
    });
    f1.destroy();

    const f2 = TestBed.createComponent(StorageHostComponent);
    f2.componentInstance.storageKey.set(key);
    f2.detectChanges();
    await Promise.resolve();
    const dt2 = f2.debugElement.children[0].componentInstance as DataTableComponent;
    expect(f2.componentInstance.sortEvents).toEqual([{ key: 'name', direction: 'asc' }]);
    expect(dt2.sort).toEqual({ key: 'name', direction: 'asc' });
    // کلید ستون ناشناخته برنمی‌گردد
    expect(dt2.filters).toEqual({ code: 'A1' });
    expect(dt2.globalSearch).toBe('آیتم');

    // همان جدول دو بار روی یک صفحه: هیچ‌کدام چیزی برنمی‌گرداند
    const f3 = TestBed.createComponent(StorageHostComponent);
    f3.componentInstance.storageKey.set(key);
    f3.detectChanges();
    await Promise.resolve();
    expect(f3.componentInstance.sortEvents).toEqual([]);
    f2.destroy();
    f3.destroy();

    // «پاک کردن فیلترها» حافظه را هم پاک می‌کند
    const f4 = TestBed.createComponent(StorageHostComponent);
    f4.componentInstance.storageKey.set(key);
    f4.detectChanges();
    await Promise.resolve();
    (f4.debugElement.children[0].componentInstance as DataTableComponent).clearAllFilters();
    expect(readTableViewState(stateKey)).toBeNull();
    f4.destroy();

    writeTableViewState(stateKey, { search: 'x' });
    clearAllTableViewStates();
    expect(readTableViewState(stateKey)).toBeNull();
  });

  it('view memory: waits for the first load before restoring, so an unfiltered reply never lands after the filtered one', async () => {
    const key = 'spec-view-memory-load';
    const stateKey = tableViewStateKey(key, window.location.pathname);
    sessionStorage.clear();
    writeTableViewState(stateKey, { filters: { title: 'x' } });
    const f = TestBed.createComponent(TestHostComponent);
    const dt = () => f.debugElement.query(By.directive(DataTableComponent)).componentInstance as DataTableComponent;
    f.componentInstance.isLoading.set(true);
    f.detectChanges();
    dt().storageKey = key;
    (dt() as any).initViewState();
    await Promise.resolve();
    expect(dt().filters).toEqual({});
    f.componentInstance.isLoading.set(false);
    f.detectChanges();
    await Promise.resolve();
    expect(dt().filters).toEqual({ title: 'x' });
    f.destroy();
    sessionStorage.clear();
  });

  it('local view persistence: with storageKey empty localStorage.setItem is never called', () => {
    const setItemSpy = vi.spyOn(localStorage, 'setItem');
    try {
      const f = TestBed.createComponent(StorageHostComponent);
      f.componentInstance.storageKey.set('');
      f.detectChanges();
      const dt = f.debugElement.children[0].componentInstance as DataTableComponent;

      dt.zoomIn();
      dt.zoomOut();
      dt.resetZoom();
      dt.toggleColumnVisibility('code');
      f.detectChanges();

      expect(setItemSpy).not.toHaveBeenCalled();
    } finally {
      setItemSpy.mockRestore();
    }
  });

  it('local view persistence: reset button appears only with storageKey and custom view, and restores defaults', () => {
    const key = 'spec-2c-reset';
    try {
      const fNoKey = TestBed.createComponent(StorageHostComponent);
      fNoKey.componentInstance.storageKey.set('');
      fNoKey.detectChanges();
      (fNoKey.debugElement.children[0].componentInstance as DataTableComponent).zoomIn();
      fNoKey.detectChanges();
      expect((fNoKey.nativeElement as HTMLElement).querySelector('button[title="بازگشت به نمای پیش‌فرض"]')).toBeNull();

      const f = TestBed.createComponent(StorageHostComponent);
      f.componentInstance.storageKey.set(key);
      f.detectChanges();
      const el = f.nativeElement as HTMLElement;
      const dt = f.debugElement.children[0].componentInstance as DataTableComponent;

      expect(el.querySelector('button[title="بازگشت به نمای پیش‌فرض"]')).toBeNull();

      dt.zoomIn();
      dt.toggleColumnVisibility('code');
      f.detectChanges();

      const resetBtn = el.querySelector('button[title="بازگشت به نمای پیش‌فرض"]') as HTMLButtonElement;
      expect(resetBtn).not.toBeNull();
      expect(resetBtn.getAttribute('aria-label')).toBe('بازگشت به نمای پیش‌فرض');

      resetBtn.click();
      f.detectChanges();

      expect(dt.zoomScale).toBe(1);
      expect(dt.columns.map(c => c.key)).toEqual(['name', 'code', 'amount']);
      expect(el.querySelector('button[title="بازگشت به نمای پیش‌فرض"]')).toBeNull();
      expect(localStorage.getItem(`dt:${key}:zoom`)).toBe('1');
      expect(JSON.parse(localStorage.getItem(`dt:${key}:columns`)!)).toEqual(['name', 'code', 'amount']);
      expect(f.componentInstance.visibleColsEvents.at(-1)).toEqual(['name', 'code', 'amount']);
      expect(f.componentInstance.sortEvents.length).toBe(0);

      f.componentInstance.sort.set({ key: 'name', direction: 'desc' });
      f.detectChanges();
      const resetBtnForSort = el.querySelector('button[title="بازگشت به نمای پیش‌فرض"]') as HTMLButtonElement;
      expect(resetBtnForSort).not.toBeNull();
      resetBtnForSort.click();
      f.detectChanges();
      expect(f.componentInstance.sortEvents).toEqual([{ key: null, direction: 'asc' }]);
    } finally {
      localStorage.removeItem(`dt:${key}:zoom`);
      localStorage.removeItem(`dt:${key}:columns`);
    }
  });

  it('live row highlight and mobile 2c: highlightKeys adds bg-amber-50 only to matching row on desktop and mobile, and mobile shows detail and footer summary', () => {
    const hFixture = TestBed.createComponent(HighlightAndMobile2cHostComponent);
    hFixture.detectChanges();
    const el = hFixture.nativeElement as HTMLElement;

    const desktopRows = Array.from(el.querySelectorAll('tbody tr')) as HTMLElement[];
    expect(desktopRows.length).toBe(3);
    expect(desktopRows[0].className).not.toContain('bg-amber-50');
    expect(desktopRows[1].className).toContain('bg-amber-50');
    expect(desktopRows[1].className).toContain('ring-amber-300');
    expect(desktopRows[2].className).not.toContain('bg-amber-50');

    const mobileCards = Array.from(el.querySelectorAll('ul > li')) as HTMLElement[];
    expect(mobileCards.length).toBe(3);
    expect(mobileCards[0].className).not.toContain('bg-amber-50');
    expect(mobileCards[1].className).toContain('bg-amber-50');
    expect(mobileCards[2].className).not.toContain('bg-amber-50');

    const mobileToggle = mobileCards[1].querySelector('button[title="جزئیات"]') as HTMLButtonElement;
    mobileToggle.click();
    hFixture.detectChanges();
    expect(mobileCards[1].querySelector('.m-detail')?.textContent).toContain('جزئیات دوم');

    const mobileSummary = el.querySelector('[data-table-footer-summary]') as HTMLElement;
    expect(mobileSummary).not.toBeNull();
    expect(mobileSummary.textContent).toContain('جمع کل');
    expect(mobileSummary.textContent).toContain('مبلغ');
    expect(mobileSummary.textContent).toContain('4,200');
  });

  it('live row highlight priority: dynamic toggle, offlinePending, selectedIds, rowClass, stickyActions, pendingChanges, and trackByKey/_offlineId', () => {
    const hFixture = TestBed.createComponent(HighlightPriorityHostComponent);
    const hHost = hFixture.componentInstance;
    const dt = hFixture.debugElement.children[0].componentInstance as DataTableComponent;
    hFixture.detectChanges();
    const el = hFixture.nativeElement as HTMLElement;

    // Initially row 0 is _offlinePending -> sky-50 on tr and li, stickyActions td has bg-surface
    let desktopRows = Array.from(el.querySelectorAll('tbody tr')) as HTMLElement[];
    let mobileCards = Array.from(el.querySelectorAll('ul > li')) as HTMLElement[];
    expect(desktopRows[0].className).toContain('bg-sky-50');
    expect(mobileCards[0].className).toContain('bg-sky-50');
    expect(desktopRows[0].querySelector('td:last-child')?.className).toContain('bg-surface');

    // Dynamic highlight add & remove on row 2
    hHost.highlightKeys.set(new Set([2]));
    hFixture.detectChanges();
    expect(desktopRows[1].className).toContain('bg-amber-50');
    expect(desktopRows[1].className).toContain('!bg-amber-50');
    expect(desktopRows[1].className).toContain('!ring-amber-300');
    expect(mobileCards[1].className).toContain('!bg-amber-50');

    hHost.highlightKeys.set(new Set());
    hFixture.detectChanges();
    expect(desktopRows[1].className).not.toContain('bg-amber-50');
    expect(desktopRows[1].className).not.toContain('!bg-amber-50');
    expect(mobileCards[1].className).not.toContain('bg-amber-50');

    // Combined: _offlinePending + selectedIds + consumer rowClass('bg-emerald-100') + pendingChanges + stickyActions
    hHost.selectedIds.set(new Set([1]));
    hHost.rowClassFn.set(() => 'bg-emerald-100');
    dt.pendingChanges.add(hHost.data()[0]);
    hHost.highlightKeys.set(new Set([1]));
    hFixture.detectChanges();

    desktopRows = Array.from(el.querySelectorAll('tbody tr')) as HTMLElement[];
    mobileCards = Array.from(el.querySelectorAll('ul > li')) as HTMLElement[];

    // Row 0 highlighted: amber wins & suppresses sky/indigo/yellow/surface
    expect(desktopRows[0].className).toContain('bg-amber-50');
    expect(desktopRows[0].className).toContain('!bg-amber-50');
    expect(desktopRows[0].className).toContain('!ring-amber-300');
    expect(desktopRows[0].className).toContain('bg-emerald-100');
    expect(desktopRows[0].className).not.toContain('bg-sky-50');
    expect(desktopRows[0].className).not.toContain('bg-indigo-50/50');
    expect(desktopRows[0].querySelector('app-offline-pending-badge')).toBeTruthy();
    expect(desktopRows[0].querySelector('td:first-child')?.className).not.toContain('bg-yellow-50');

    const stickyTd0 = desktopRows[0].querySelector('td:last-child') as HTMLElement;
    expect(stickyTd0.className).toContain('bg-amber-50');
    expect(stickyTd0.className).not.toContain('bg-surface');
    expect(stickyTd0.className).not.toContain('group-hover:bg-surface-muted');

    expect(mobileCards[0].className).toContain('!bg-amber-50');
    expect(mobileCards[0].className).not.toContain('bg-sky-50');
    expect(mobileCards[0].className).not.toContain('bg-indigo-50/50');

    // _offlineId fallback match (row 2 has no id, only _offlineId: 'off-3')
    hHost.highlightKeys.set(new Set(['off-3']));
    hFixture.detectChanges();
    expect(desktopRows[2].className).toContain('!bg-amber-50');
    expect(desktopRows[0].className).toContain('bg-sky-50');
    expect(desktopRows[0].className).toContain('bg-indigo-50/50');
    expect(desktopRows[0].querySelector('td:first-child')?.className).toContain('bg-yellow-50');

    // Custom trackByKey ('code') match
    hHost.trackByKey.set('code');
    hHost.highlightKeys.set(new Set(['C2']));
    hFixture.detectChanges();
    expect(desktopRows[1].className).toContain('!bg-amber-50');
    expect(desktopRows[0].className).not.toContain('!bg-amber-50');
  });

  it('local view persistence: DOM zoom buttons, column toggle checkboxes, select-all, and column drag-drop update localStorage', () => {
    const key = 'spec-2c-dom-actions';
    try {
      const f = TestBed.createComponent(StorageHostComponent);
      f.componentInstance.storageKey.set(key);
      f.detectChanges();
      const el = f.nativeElement as HTMLElement;
      const dt = f.debugElement.children[0].componentInstance as DataTableComponent;

      // Zoom DOM buttons
      const zoomInBtn = el.querySelector('button[aria-label="بزرگ‌نمایی (Zoom In)"]') as HTMLButtonElement;
      const zoomOutBtn = el.querySelector('button[aria-label="کوچک‌نمایی (Zoom Out)"]') as HTMLButtonElement;
      const resetZoomBtn = el.querySelector('button[title="اندازه اصلی (100%)"]') as HTMLButtonElement;

      zoomInBtn.click();
      f.detectChanges();
      expect(localStorage.getItem(`dt:${key}:zoom`)).toBe('1.1');

      zoomOutBtn.click();
      zoomOutBtn.click();
      f.detectChanges();
      expect(localStorage.getItem(`dt:${key}:zoom`)).toBe('0.9');

      resetZoomBtn.click();
      f.detectChanges();
      expect(localStorage.getItem(`dt:${key}:zoom`)).toBe('1');

      // Reset button focus-visible ring classes
      dt.zoomIn();
      f.detectChanges();
      const resetViewBtn = el.querySelector('button[title="بازگشت به نمای پیش‌فرض"]') as HTMLButtonElement;
      expect(resetViewBtn.className).toContain('focus-visible:outline-none');
      expect(resetViewBtn.className).toContain('focus-visible:ring-2');
      expect(resetViewBtn.className).toContain('focus-visible:ring-indigo-500');
      resetViewBtn.click();
      f.detectChanges();

      // Open column toggle popup and click column checkbox
      const colToggleBtn = el.querySelector('button[aria-label="انتخاب ستون‌ها"]') as HTMLButtonElement;
      colToggleBtn.click();
      f.detectChanges();

      const popupCheckboxes = Array.from(el.querySelectorAll('div.z-50 input[type="checkbox"]')) as HTMLInputElement[];
      // [0] is select-all, [1..3] are name, code, amount
      expect(popupCheckboxes.length).toBe(4);
      popupCheckboxes[2].click(); // toggle 'code'
      f.detectChanges();
      expect(JSON.parse(localStorage.getItem(`dt:${key}:columns`)!)).toEqual(['name', 'amount']);

      // toggleAllColumns via DOM checkbox
      popupCheckboxes[0].click(); // checked -> all columns
      f.detectChanges();
      expect(JSON.parse(localStorage.getItem(`dt:${key}:columns`)!)).toEqual(['name', 'code', 'amount']);

      popupCheckboxes[0].click(); // unchecked -> empty array
      f.detectChanges();
      expect(JSON.parse(localStorage.getItem(`dt:${key}:columns`)!)).toEqual([]);

      // Restore all via checkbox then test drag-and-drop reordering
      popupCheckboxes[0].click();
      f.detectChanges();

      const ths = Array.from(el.querySelectorAll('thead tr:first-child th[draggable="true"]')) as HTMLElement[];
      expect(ths.length).toBe(3);
      ths[0].dispatchEvent(Object.assign(new Event('dragstart'), { dataTransfer: { effectAllowed: '' } }));
      ths[2].dispatchEvent(Object.assign(new Event('drop'), { dataTransfer: { dropEffect: '' } }));
      f.detectChanges();
      expect(JSON.parse(localStorage.getItem(`dt:${key}:columns`)!)).toEqual(['code', 'amount', 'name']);
    } finally {
      localStorage.removeItem(`dt:${key}:zoom`);
      localStorage.removeItem(`dt:${key}:columns`);
    }
  });

  it('local view persistence: async tableViewApi.getAll resolving after ngAfterContentInit does not clobber local columns or resetView, while manual applyView persists', () => {
    const localKey = 'spec-2c-async-local';
    const resetKey = 'spec-2c-async-reset';
    try {
      // Case 1: localStorage already has saved columns before async server view arrives
      localStorage.setItem(`dt:${localKey}:columns`, JSON.stringify(['name', 'amount']));
      const subject1 = new Subject<TableViewState[]>();
      mockTableViewApi.getAll.mockReturnValueOnce(subject1.asObservable());

      const f1 = TestBed.createComponent(StorageHostComponent);
      f1.componentInstance.storageKey.set(localKey);
      f1.componentInstance.tableName.set('tbl_async_1');
      f1.detectChanges();

      const dt1 = f1.debugElement.children[0].componentInstance as DataTableComponent;
      expect(dt1.columns.map(c => c.key)).toEqual(['name', 'amount']);

      const srvView: TableViewState = { id: 42, table_name: 'tbl_async_1', view_name: 'ServerDefault', columns_state: ['code'], is_last_selected: true };
      subject1.next([srvView]);
      f1.detectChanges();

      // Local columns are NOT overwritten
      expect(dt1.columns.map(c => c.key)).toEqual(['name', 'amount']);
      expect(JSON.parse(localStorage.getItem(`dt:${localKey}:columns`)!)).toEqual(['name', 'amount']);
      expect(dt1.savedViews).toEqual([srvView]);

      // Manual applyView(view, false) DOES apply and persist locally
      dt1.applyView(srvView, false);
      f1.detectChanges();
      expect(dt1.columns.map(c => c.key)).toEqual(['code']);
      expect(JSON.parse(localStorage.getItem(`dt:${localKey}:columns`)!)).toEqual(['code']);
      expect(mockTableViewApi.setLastSelected).toHaveBeenCalledWith(42);

      // Case 2: User calls resetView() before async server view resolves
      const subject2 = new Subject<TableViewState[]>();
      mockTableViewApi.getAll.mockReturnValueOnce(subject2.asObservable());

      const f2 = TestBed.createComponent(StorageHostComponent);
      f2.componentInstance.storageKey.set(resetKey);
      f2.componentInstance.tableName.set('tbl_async_2');
      f2.detectChanges();

      const dt2 = f2.debugElement.children[0].componentInstance as DataTableComponent;
      dt2.toggleColumnVisibility('code');
      dt2.resetView();
      f2.detectChanges();

      subject2.next([{ id: 43, table_name: 'tbl_async_2', view_name: 'S', columns_state: ['code'], is_last_selected: true }]);
      f2.detectChanges();

      expect(dt2.columns.map(c => c.key)).toEqual(['name', 'code', 'amount']);
      expect(JSON.parse(localStorage.getItem(`dt:${resetKey}:columns`)!)).toEqual(['name', 'code', 'amount']);

      // Case 3: Offline error on getAll() does not throw unhandled error
      mockTableViewApi.getAll.mockReturnValueOnce(throwError(() => new Error('offline')));
      const fErr = TestBed.createComponent(StorageHostComponent);
      fErr.componentInstance.storageKey.set(resetKey);
      fErr.componentInstance.tableName.set('tbl_err');
      expect(() => fErr.detectChanges()).not.toThrow();
    } finally {
      [localKey, resetKey].forEach(k => {
        localStorage.removeItem(`dt:${k}:zoom`);
        localStorage.removeItem(`dt:${k}:columns`);
      });
    }
  });

  it('local view persistence: respects parent [visibleColumns] subset baseline, dynamic storageKey changes, and invalid zoom/empty columns fallbacks', () => {
    const subKey = 'spec-2c-subset';
    const keyA = 'spec-2c-dyn-a';
    const keyB = 'spec-2c-dyn-b';
    const keyC = 'spec-2c-dyn-c';
    const fallbackKey = 'spec-2c-fallbacks';
    try {
      // Subset baseline with two-way visibleColumns binding
      const fSub = TestBed.createComponent(StorageSubsetHostComponent);
      fSub.componentInstance.storageKey.set(subKey);
      fSub.componentInstance.twoWaySync = true;
      fSub.detectChanges();

      const elSub = fSub.nativeElement as HTMLElement;
      const dtSub = fSub.debugElement.children[0].componentInstance as DataTableComponent;
      expect(dtSub.hasCustomView).toBe(false);
      expect(elSub.querySelector('button[title="بازگشت به نمای پیش‌فرض"]')).toBeNull();
      expect(dtSub.columns.map(c => c.key)).toEqual(['name', 'amount']);

      dtSub.toggleColumnVisibility('code');
      fSub.detectChanges();
      expect(dtSub.hasCustomView).toBe(true);
      expect(dtSub.columns.map(c => c.key)).toEqual(['name', 'amount', 'code']);

      const resetBtn = elSub.querySelector('button[title="بازگشت به نمای پیش‌فرض"]') as HTMLButtonElement;
      expect(resetBtn).not.toBeNull();
      resetBtn.click();
      fSub.detectChanges();

      expect(dtSub.hasCustomView).toBe(false);
      expect(dtSub.columns.map(c => c.key)).toEqual(['name', 'amount']);
      expect(fSub.componentInstance.visibleColumns()).toEqual(['name', 'amount']);
      expect(JSON.parse(localStorage.getItem(`dt:${subKey}:columns`)!)).toEqual(['name', 'amount']);
      expect(elSub.querySelector('button[title="بازگشت به نمای پیش‌فرض"]')).toBeNull();

      // Dynamic storageKey change via OnChanges
      localStorage.setItem(`dt:${keyB}:zoom`, '1.2');
      localStorage.setItem(`dt:${keyB}:columns`, JSON.stringify(['amount', 'name']));

      const fDyn = TestBed.createComponent(StorageHostComponent);
      fDyn.componentInstance.storageKey.set(keyA);
      fDyn.detectChanges();
      const dtDyn = fDyn.debugElement.children[0].componentInstance as DataTableComponent;
      dtDyn.zoomIn();
      dtDyn.toggleColumnVisibility('code');
      fDyn.detectChanges();
      expect(dtDyn.zoomScale).toBe(1.1);
      expect(dtDyn.columns.map(c => c.key)).toEqual(['name', 'amount']);

      fDyn.componentInstance.storageKey.set(keyB);
      fDyn.detectChanges();
      expect(dtDyn.zoomScale).toBe(1.2);
      expect(dtDyn.columns.map(c => c.key)).toEqual(['amount', 'name']);

      fDyn.componentInstance.storageKey.set(keyC);
      fDyn.detectChanges();
      expect(dtDyn.zoomScale).toBe(1);
      expect(dtDyn.columns.map(c => c.key)).toEqual(['name', 'code', 'amount']);

      // Out-of-range zoom ('0.2', '9') and empty '[]' columns fallback
      localStorage.setItem(`dt:${fallbackKey}:zoom`, '0.2');
      localStorage.setItem(`dt:${fallbackKey}:columns`, '[]');
      const fLow = TestBed.createComponent(StorageHostComponent);
      fLow.componentInstance.storageKey.set(fallbackKey);
      fLow.detectChanges();
      const dtLow = fLow.debugElement.children[0].componentInstance as DataTableComponent;
      expect(dtLow.zoomScale).toBe(1);
      expect(dtLow.columns.map(c => c.key)).toEqual(['name', 'code', 'amount']);

      localStorage.setItem(`dt:${fallbackKey}:zoom`, '9');
      fLow.componentInstance.storageKey.set('');
      fLow.detectChanges();
      fLow.componentInstance.storageKey.set(fallbackKey);
      fLow.detectChanges();
      expect(dtLow.zoomScale).toBe(1);
    } finally {
      [subKey, keyA, keyB, keyC, fallbackKey].forEach(k => {
        localStorage.removeItem(`dt:${k}:zoom`);
        localStorage.removeItem(`dt:${k}:columns`);
      });
    }
  });

  it('footer totals edge cases: hidden when data is empty, renders 0 and negative in bdi[dir=ltr], ignores NaN/Infinity, and handles all columns having footer', () => {
    const fFixture = TestBed.createComponent(FooterEdgeCasesHostComponent);
    const fHost = fFixture.componentInstance;
    const el = fFixture.nativeElement as HTMLElement;

    // 1. data = [] hides both desktop tfoot and mobile summary even when footer is set
    fHost.amountFooter.set(1500);
    fHost.data.set([]);
    fFixture.detectChanges();
    expect(el.querySelector('tfoot')).toBeNull();
    expect(el.querySelector('[data-table-footer-summary]')).toBeNull();

    // 2. [footer]="0" renders 0 inside <bdi dir="ltr"> on both desktop and mobile
    fHost.data.set([{ id: 1, name: 'تست', amount: 0 }]);
    fHost.amountFooter.set(0);
    fFixture.detectChanges();

    const tfootZero = el.querySelector('tfoot') as HTMLElement;
    expect(tfootZero).not.toBeNull();
    const zeroBdiDesktop = tfootZero.querySelector('bdi[dir="ltr"]');
    expect(zeroBdiDesktop?.textContent?.trim()).toBe('0');

    const mobileSummaryZero = el.querySelector('[data-table-footer-summary]') as HTMLElement;
    const mobileDd = mobileSummaryZero.querySelector('dd');
    expect(mobileDd?.className).toContain('tabular-nums');
    expect(mobileDd?.querySelector('bdi[dir="ltr"]')?.textContent?.trim()).toBe('0');

    // 3. Negative number renders inside <bdi dir="ltr">
    fHost.amountFooter.set(-1500);
    fFixture.detectChanges();
    expect(el.querySelector('tfoot bdi[dir="ltr"]')?.textContent?.trim()).toBe('-1,500');
    expect(el.querySelector('[data-table-footer-summary] bdi[dir="ltr"]')?.textContent?.trim()).toBe('-1,500');

    // 4. NaN / Infinity does not trigger tfoot/mobile summary or print "NaN"/"Infinity"
    fHost.amountFooter.set(Number.NaN);
    fFixture.detectChanges();
    expect(el.querySelector('tfoot')).toBeNull();
    expect(el.querySelector('[data-table-footer-summary]')).toBeNull();
    expect(el.textContent).not.toContain('NaN');

    fHost.amountFooter.set(Number.POSITIVE_INFINITY);
    fFixture.detectChanges();
    expect(el.querySelector('tfoot')).toBeNull();
    expect(el.querySelector('[data-table-footer-summary]')).toBeNull();
    expect(el.textContent).not.toContain('Infinity');

    // 5. All visible columns have footer (footerLabelColumn === null)
    fHost.nameFooter.set('فقط متن');
    fHost.amountFooter.set(500);
    fFixture.detectChanges();
    const dt = fFixture.debugElement.children[0].componentInstance as DataTableComponent;
    expect(dt.footerLabelColumn).toBeNull();
    const allCells = Array.from(el.querySelectorAll('tfoot tr td')).map(td => td.textContent?.trim());
    expect(allCells).toEqual(['فقط متن', '500']);
    expect(el.querySelector('tfoot')?.textContent).not.toContain('جمع کل');
  });

  it('expandable rows edge cases: detail click ignores rowClick, mobile aria-expanded/chevron, colspan calculation, !multiExpand close event order, and expand button first before rowActions', () => {
    const expFixture = TestBed.createComponent(ExpandableEdgeHostComponent);
    const expHost = expFixture.componentInstance;
    expFixture.detectChanges();
    const el = expFixture.nativeElement as HTMLElement;

    // Expand button placed FIRST before #rowActions in both desktop and mobile
    const desktopActionContainer = el.querySelector('tbody tr td:last-child > div') as HTMLElement;
    expect(desktopActionContainer.children[0].getAttribute('title')).toBe('جزئیات');
    // #rowActions now sits inside app-row-actions (4 visible + "more"), still right after the expand button
    expect(desktopActionContainer.children[1].tagName).toBe('APP-ROW-ACTIONS');
    expect(desktopActionContainer.children[1].querySelector('.exp-custom-action')).not.toBeNull();

    const mobileFirstLi = el.querySelector('ul > li') as HTMLElement;
    const mobileBtns = Array.from(mobileFirstLi.querySelectorAll('button')) as HTMLButtonElement[];
    expect(mobileBtns[0].getAttribute('title')).toBe('جزئیات');
    expect(mobileBtns[1].classList.contains('exp-custom-action')).toBe(true);

    // Desktop expand & colspan with selectable + showRowNumber + visibleColumns(['name']) + actions = 4
    const desktopToggles = Array.from(el.querySelectorAll('tbody button[title="جزئیات"]')) as HTMLButtonElement[];
    desktopToggles[0].click();
    expFixture.detectChanges();

    const detailRow = el.querySelector('tbody tr.bg-surface-muted\\/50') as HTMLElement;
    expect(detailRow).not.toBeNull();
    expect(detailRow.querySelector('td')?.getAttribute('colspan')).toBe('4');

    // Clicking inside desktop detail content and mobile .no-row-click does NOT emit rowClick
    (detailRow.querySelector('.row-detail-content') as HTMLElement).click();
    const mobileDetailContainer = mobileFirstLi.querySelector('.no-row-click') as HTMLElement;
    expect(mobileDetailContainer).not.toBeNull();
    (mobileDetailContainer.querySelector('.row-detail-content') as HTMLElement).click();
    expFixture.detectChanges();
    expect(expHost.rowClicks.length).toBe(0);

    // Update visibleColumns + selectable and check colspan recalculates (0 + 1 + 2 + 1 = 4) -> then hide rowNumber (0 + 0 + 2 + 1 = 3)
    expHost.selectable.set(false);
    expHost.showRowNumber.set(false);
    expHost.visibleColumns.set(['name', 'code']);
    expFixture.detectChanges();
    expect(el.querySelector('tbody tr.bg-surface-muted\\/50 td')?.getAttribute('colspan')).toBe('3');

    // !multiExpand auto-closing row 1 emits expanded:false for row 1 BEFORE expanded:true for row 2
    const row1 = expHost.data()[0];
    const row2 = expHost.data()[1];
    const desktopTogglesAfter = Array.from(el.querySelectorAll('tbody button[title="جزئیات"]')) as HTMLButtonElement[];
    desktopTogglesAfter[1].click();
    expFixture.detectChanges();

    expect(expHost.expandChanges).toEqual([
      { row: row1, expanded: true },
      { row: row1, expanded: false },
      { row: row2, expanded: true },
    ]);

    // Mobile toggle button aria-expanded & SVG chevron switching
    const mobileLi2 = el.querySelectorAll('ul > li')[1] as HTMLElement;
    const mobileToggle2 = mobileLi2.querySelector('button[title="جزئیات"]') as HTMLButtonElement;
    expect(mobileToggle2.getAttribute('aria-expanded')).toBe('true');
    const openChevronHtml = mobileToggle2.querySelector('svg')?.innerHTML ?? '';

    mobileToggle2.click();
    expFixture.detectChanges();
    expect(mobileToggle2.getAttribute('aria-expanded')).toBe('false');
    const closedChevronHtml = mobileToggle2.querySelector('svg')?.innerHTML ?? '';
    expect(closedChevronHtml).not.toBe(openChevronHtml);
  });

  it('3a-1: filterMinKey and filterMaxKey on range write and clear the custom keys', () => {
    const sFixture = TestBed.createComponent(Session3aHostComponent);
    const sHost = sFixture.componentInstance;
    sHost.rangeMinKey.set('amt_from');
    sHost.rangeMaxKey.set('amt_to');
    sFixture.detectChanges();
    const el = sFixture.nativeElement as HTMLElement;

    const filterTh = el.querySelectorAll('thead tr:nth-child(2) th')[0] as HTMLElement;
    const triggerBtn = filterTh.querySelector('button') as HTMLButtonElement;
    triggerBtn.click();
    sFixture.detectChanges();

    const rangeInputs = filterTh.querySelectorAll('input[type="number"]') as NodeListOf<HTMLInputElement>;
    expect(rangeInputs.length).toBe(2);
    rangeInputs[0].value = '100';
    rangeInputs[0].dispatchEvent(new Event('input'));
    rangeInputs[1].value = '500';
    rangeInputs[1].dispatchEvent(new Event('input'));
    sFixture.detectChanges();

    const applyBtn = Array.from(filterTh.querySelectorAll('button')).find(b => b.textContent?.trim() === 'اعمال') as HTMLButtonElement;
    applyBtn.click();
    sFixture.detectChanges();

    const applied = sHost.filterEvents[sHost.filterEvents.length - 1];
    expect(applied['amt_from']).toBe('100');
    expect(applied['amt_to']).toBe('500');
    expect(applied['amount_min']).toBeUndefined();
    expect(applied['amount_max']).toBeUndefined();

    triggerBtn.click();
    sFixture.detectChanges();
    const clearBtn = Array.from(filterTh.querySelectorAll('button')).find(b => b.textContent?.trim() === 'پاک کردن') as HTMLButtonElement;
    clearBtn.click();
    sFixture.detectChanges();

    const cleared = sHost.filterEvents[sHost.filterEvents.length - 1];
    expect(cleared['amt_from']).toBeUndefined();
    expect(cleared['amt_to']).toBeUndefined();
    expect(cleared['amount']).toBeUndefined();
  });

  it('3a-2: filterMinKey and filterMaxKey on date_range write and clear the custom keys', () => {
    const sFixture = TestBed.createComponent(Session3aHostComponent);
    const sHost = sFixture.componentInstance;
    sHost.dateMinKey.set('date_from');
    sHost.dateMaxKey.set('date_to');
    sHost.dateRangeValue.set('iso');
    sFixture.detectChanges();
    const el = sFixture.nativeElement as HTMLElement;

    const filterTh = el.querySelectorAll('thead tr:nth-child(2) th')[1] as HTMLElement;
    const triggerBtn = filterTh.querySelector('button') as HTMLButtonElement;
    triggerBtn.click();
    sFixture.detectChanges();

    const pickers = sFixture.debugElement.queryAll(By.css('app-date-input'));
    expect(pickers.length).toBe(2);
    dtPickDate(pickers[0].nativeElement, '1405/02/10');
    dtPickDate(pickers[1].nativeElement, '1405/02/20');
    sFixture.detectChanges();

    const applyBtn = Array.from(filterTh.querySelectorAll('button')).find(b => b.textContent?.trim() === 'اعمال') as HTMLButtonElement;
    applyBtn.click();
    sFixture.detectChanges();

    const applied = sHost.filterEvents[sHost.filterEvents.length - 1];
    expect(applied['date_from']).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(applied['date_to']).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(applied['date_after']).toBeUndefined();
    expect(applied['date_before']).toBeUndefined();

    triggerBtn.click();
    sFixture.detectChanges();
    const clearBtn = Array.from(filterTh.querySelectorAll('button')).find(b => b.textContent?.trim() === 'پاک کردن') as HTMLButtonElement;
    clearBtn.click();
    sFixture.detectChanges();

    const cleared = sHost.filterEvents[sHost.filterEvents.length - 1];
    expect(cleared['date_from']).toBeUndefined();
    expect(cleared['date_to']).toBeUndefined();
    expect(cleared['date']).toBeUndefined();
  });

  it('3a-3: dateRangeValue "shamsi" writes the picked Shamsi value unchanged without ISO conversion', () => {
    const sFixture = TestBed.createComponent(Session3aHostComponent);
    const sHost = sFixture.componentInstance;
    sHost.dateMinKey.set('date_from');
    sHost.dateMaxKey.set('date_to');
    sHost.dateRangeValue.set('shamsi');
    sFixture.detectChanges();
    const el = sFixture.nativeElement as HTMLElement;

    const filterTh = el.querySelectorAll('thead tr:nth-child(2) th')[1] as HTMLElement;
    (filterTh.querySelector('button') as HTMLButtonElement).click();
    sFixture.detectChanges();

    const pickers = sFixture.debugElement.queryAll(By.css('app-date-input'));
    dtPickDate(pickers[0].nativeElement, '1405/02/10');
    dtPickDate(pickers[1].nativeElement, '1405/02/20');
    sFixture.detectChanges();

    const applyBtn = Array.from(filterTh.querySelectorAll('button')).find(b => b.textContent?.trim() === 'اعمال') as HTMLButtonElement;
    applyBtn.click();
    sFixture.detectChanges();

    const applied = sHost.filterEvents[sHost.filterEvents.length - 1];
    expect(applied['date_from']).toBe('1405/02/10');
    expect(applied['date_to']).toBe('1405/02/20');
  });

  it('3a-4: default keys stay unchanged when filterMinKey, filterMaxKey and dateRangeValue are omitted/empty', () => {
    const sFixture = TestBed.createComponent(Session3aHostComponent);
    const sHost = sFixture.componentInstance;
    sFixture.detectChanges();
    const el = sFixture.nativeElement as HTMLElement;

    const amountTh = el.querySelectorAll('thead tr:nth-child(2) th')[0] as HTMLElement;
    (amountTh.querySelector('button') as HTMLButtonElement).click();
    sFixture.detectChanges();

    const rangeInputs = amountTh.querySelectorAll('input[type="number"]') as NodeListOf<HTMLInputElement>;
    rangeInputs[0].value = '10';
    rangeInputs[0].dispatchEvent(new Event('input'));
    rangeInputs[1].value = '50';
    rangeInputs[1].dispatchEvent(new Event('input'));
    sFixture.detectChanges();
    (Array.from(amountTh.querySelectorAll('button')).find(b => b.textContent?.trim() === 'اعمال') as HTMLButtonElement).click();
    sFixture.detectChanges();

    const rangeApplied = sHost.filterEvents[sHost.filterEvents.length - 1];
    expect(rangeApplied['amount_min']).toBe('10');
    expect(rangeApplied['amount_max']).toBe('50');

    const dateTh = el.querySelectorAll('thead tr:nth-child(2) th')[1] as HTMLElement;
    (dateTh.querySelector('button') as HTMLButtonElement).click();
    sFixture.detectChanges();
    const pickers = sFixture.debugElement.queryAll(By.css('app-date-input'));
    dtPickDate(pickers[0].nativeElement, '1405/01/01');
    dtPickDate(pickers[1].nativeElement, '1405/01/05');
    sFixture.detectChanges();
    (Array.from(dateTh.querySelectorAll('button')).find(b => b.textContent?.trim() === 'اعمال') as HTMLButtonElement).click();
    sFixture.detectChanges();

    const dateApplied = sHost.filterEvents[sHost.filterEvents.length - 1];
    expect(dateApplied['date_after']).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(dateApplied['date_before']).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it('3a-5: an outside filters change ticks the right checkbox option', () => {
    const sFixture = TestBed.createComponent(Session3aHostComponent);
    const sHost = sFixture.componentInstance;
    sFixture.detectChanges();
    const el = sFixture.nativeElement as HTMLElement;

    const statusTh = el.querySelectorAll('thead tr:nth-child(2) th')[2] as HTMLElement;
    (statusTh.querySelector('button') as HTMLButtonElement).click();
    sFixture.detectChanges();

    let checkboxes = Array.from(statusTh.querySelectorAll('input[type="checkbox"]')) as HTMLInputElement[];
    expect(checkboxes.map(cb => cb.checked)).toEqual([false, false]);

    sHost.filters.set({ status: 'approved' });
    sFixture.detectChanges();

    checkboxes = Array.from(statusTh.querySelectorAll('input[type="checkbox"]')) as HTMLInputElement[];
    expect(checkboxes.map(cb => cb.checked)).toEqual([false, true]);
  });

  it('3a-6: an outside filters change updates the active filter chips and range/date dropdown labels', () => {
    const sFixture = TestBed.createComponent(Session3aHostComponent);
    const sHost = sFixture.componentInstance;
    sHost.rangeMinKey.set('amt_from');
    sHost.dateMinKey.set('date_from');
    sHost.dateRangeValue.set('shamsi');
    sFixture.detectChanges();
    const el = sFixture.nativeElement as HTMLElement;

    expect(el.querySelector('[data-active-filter-chips]')).toBeNull();

    sHost.filters.set({ status: 'approved', amt_from: '250', date_from: '1405/03/01' });
    sFixture.detectChanges();

    const chips = Array.from(el.querySelectorAll('[data-filter-chip]')).map(c => c.textContent?.trim());
    expect(chips.length).toBe(3);
    expect(chips.some(t => t?.includes('تایید شده'))).toBe(true);
    expect(chips.some(t => t?.includes('بیشتر از 250'))).toBe(true);
    expect(chips.some(t => t?.includes('از 1405/03/01'))).toBe(true);

    const amountBtnText = el.querySelectorAll('thead tr:nth-child(2) th')[0].querySelector('button')?.textContent?.trim();
    const dateBtnText = el.querySelectorAll('thead tr:nth-child(2) th')[1].querySelector('button')?.textContent?.trim();
    expect(amountBtnText).toContain('بیشتر از 250');
    expect(dateBtnText).toContain('از 1405/03/01');

    sHost.filters.set({ status: 'pending' });
    sFixture.detectChanges();

    const nextChips = Array.from(el.querySelectorAll('[data-filter-chip]')).map(c => c.textContent?.trim());
    expect(nextChips.length).toBe(1);
    expect(nextChips[0]).toContain('در انتظار');
  });

  it('3a-7: an outside filters change emits no filterChanged event', () => {
    const sFixture = TestBed.createComponent(Session3aHostComponent);
    const sHost = sFixture.componentInstance;
    sFixture.detectChanges();
    expect(sHost.filterEvents.length).toBe(0);

    sHost.filters.set({ status: 'approved', amount_min: '100', payee_search: 'علی' });
    sFixture.detectChanges();
    expect(sHost.filterEvents.length).toBe(0);

    sHost.filters.set({});
    sFixture.detectChanges();
    expect(sHost.filterEvents.length).toBe(0);
  });

  it('3a-8: a changed column filterOptions after first render shows the new options', () => {
    const sFixture = TestBed.createComponent(Session3aHostComponent);
    const sHost = sFixture.componentInstance;
    sHost.statusOptions.set([{ label: 'اولیه', value: 'init' }]);
    sFixture.detectChanges();
    const el = sFixture.nativeElement as HTMLElement;

    const statusTh = el.querySelectorAll('thead tr:nth-child(2) th')[2] as HTMLElement;
    (statusTh.querySelector('button') as HTMLButtonElement).click();
    sFixture.detectChanges();

    let optionLabels = Array.from(statusTh.querySelectorAll('label span')).map(s => s.textContent?.trim());
    expect(optionLabels).toEqual(['اولیه']);

    sHost.statusOptions.set([
      { label: 'جدید یک', value: 'n1' },
      { label: 'جدید دو', value: 'n2' },
    ]);
    sFixture.detectChanges();

    optionLabels = Array.from(statusTh.querySelectorAll('label span')).map(s => s.textContent?.trim());
    expect(optionLabels).toEqual(['جدید یک', 'جدید دو']);
  });

  it('3a-9: indexOffset 20 shows 21 on the first row in desktop and mobile card views', () => {
    const sFixture = TestBed.createComponent(Session3aHostComponent);
    const sHost = sFixture.componentInstance;
    sHost.showRowNumber.set(true);
    sHost.indexOffset.set(20);
    sFixture.detectChanges();
    const el = sFixture.nativeElement as HTMLElement;

    const rowNumbers = Array.from(el.querySelectorAll('tbody tr')).map(tr => tr.querySelector('td')?.textContent?.trim());
    expect(rowNumbers).toEqual(['21', '22']);

    const mFixture = TestBed.createComponent(Session3aMobileOffsetHostComponent);
    mFixture.detectChanges();
    const mEl = mFixture.nativeElement as HTMLElement;
    const mobileRowNumbers = Array.from(mEl.querySelectorAll('ul > li')).map(li => li.querySelector('span')?.textContent?.trim());
    expect(mobileRowNumbers).toEqual(['21', '22']);
  });

  it('3a-10: indexOffset null keeps today\'s (currentPage - 1) * pageSize + index + 1 numbering', () => {
    const sFixture = TestBed.createComponent(Session3aHostComponent);
    const sHost = sFixture.componentInstance;
    sHost.showRowNumber.set(true);
    sHost.pageSize.set(20);
    sHost.currentPage.set(3);
    sHost.indexOffset.set(null);
    sFixture.detectChanges();
    const el = sFixture.nativeElement as HTMLElement;

    const rowNumbers = Array.from(el.querySelectorAll('tbody tr')).map(tr => tr.querySelector('td')?.textContent?.trim());
    expect(rowNumbers).toEqual(['41', '42']);
  });

  it('3a-11: clicking a chip remove button removes only that filter option and emits filterChanged', () => {
    const sFixture = TestBed.createComponent(Session3aHostComponent);
    const sHost = sFixture.componentInstance;
    sHost.filters.set({ status: 'approved,pending', amount_min: '100' });
    sFixture.detectChanges();
    const el = sFixture.nativeElement as HTMLElement;

    expect(el.querySelectorAll('[data-filter-chip]').length).toBe(3);
    const statusRemoveBtn = el.querySelector('[data-filter-chip][data-filter-key="status"] button') as HTMLButtonElement;
    expect(statusRemoveBtn).not.toBeNull();
    statusRemoveBtn.click();
    sFixture.detectChanges();

    expect(sHost.filterEvents.length).toBe(1);
    expect(sHost.filterEvents[0]).toEqual({ status: 'pending', amount_min: '100' });
    expect(el.querySelectorAll('[data-filter-chip]').length).toBe(2);
  });

  // ── Session 3a review fixes (#3) ──
  const s3aTh = (el: HTMLElement, i: number) => el.querySelectorAll('thead tr:nth-child(2) th')[i] as HTMLElement;
  const s3aBtn = (root: HTMLElement, text: string) =>
    Array.from(root.querySelectorAll('button')).find(b => b.textContent?.trim() === text) as HTMLButtonElement | undefined;
  const s3aType = (input: HTMLInputElement, value: string) => {
    input.value = value;
    input.dispatchEvent(new Event('input'));
  };
  const s3aComp = (f: ComponentFixture<Session3aHostComponent>) =>
    f.debugElement.query(By.directive(DataTableComponent)).componentInstance as DataTableComponent;
  const s3aLast = (h: Session3aHostComponent) => h.filterEvents[h.filterEvents.length - 1];

  it('3a-12: custom range keys handle single bounds, value 0, empty Apply clearing and never write filters[col.key]', () => {
    const f = TestBed.createComponent(Session3aHostComponent);
    const h = f.componentInstance;
    h.rangeMinKey.set('amt_from');
    h.rangeMaxKey.set('amt_to');
    f.detectChanges();
    const el = f.nativeElement as HTMLElement;
    const th = s3aTh(el, 0);
    const trigger = th.querySelector('button') as HTMLButtonElement;

    trigger.click();
    f.detectChanges();
    let inputs = th.querySelectorAll('input[type="number"]') as NodeListOf<HTMLInputElement>;
    s3aType(inputs[0], '0');
    f.detectChanges();
    s3aBtn(th, 'اعمال')!.click();
    f.detectChanges();
    expect(s3aLast(h)).toEqual({ amt_from: '0' });
    expect(el.querySelector('[data-filter-chip][data-filter-key="amount"]')?.textContent).toContain('بیشتر از 0');

    trigger.click();
    f.detectChanges();
    inputs = th.querySelectorAll('input[type="number"]') as NodeListOf<HTMLInputElement>;
    s3aType(inputs[0], '');
    s3aType(inputs[1], '500');
    f.detectChanges();
    s3aBtn(th, 'اعمال')!.click();
    f.detectChanges();
    expect(s3aLast(h)).toEqual({ amt_to: '500' });

    trigger.click();
    f.detectChanges();
    inputs = th.querySelectorAll('input[type="number"]') as NodeListOf<HTMLInputElement>;
    s3aType(inputs[0], '');
    s3aType(inputs[1], '');
    f.detectChanges();
    const before = h.filterEvents.length;
    s3aBtn(th, 'اعمال')!.click();
    f.detectChanges();
    expect(h.filterEvents.length).toBe(before + 1);
    expect(s3aLast(h)).toEqual({});
    expect(el.querySelector('[data-active-filter-chips]')).toBeNull();
  });

  it('3a-13: legacy range keeps the summary key and empty Apply clears an outside-set filter', async () => {
    const f = TestBed.createComponent(Session3aHostComponent);
    const h = f.componentInstance;
    f.detectChanges();
    const el = f.nativeElement as HTMLElement;
    const th = s3aTh(el, 0);

    h.filters.set({ amount: 'بیشتر از 5', amount_min: '5', status: 'approved' });
    f.detectChanges();
    (th.querySelector('button') as HTMLButtonElement).click();
    f.detectChanges();
    await f.whenStable();
    f.detectChanges();
    const inputs = th.querySelectorAll('input[type="number"]') as NodeListOf<HTMLInputElement>;
    expect(inputs[0].value).toBe('5');
    s3aType(inputs[0], '');
    f.detectChanges();
    s3aBtn(th, 'اعمال')!.click();
    f.detectChanges();
    expect(s3aLast(h)).toEqual({ status: 'approved' });

    (th.querySelector('button') as HTMLButtonElement).click();
    f.detectChanges();
    const again = th.querySelectorAll('input[type="number"]') as NodeListOf<HTMLInputElement>;
    s3aType(again[0], '0');
    f.detectChanges();
    s3aBtn(th, 'اعمال')!.click();
    f.detectChanges();
    expect(s3aLast(h)).toEqual({ status: 'approved', amount: 'بیشتر از 0', amount_min: '0' });
  });

  it('3a-14: filterType="date" with custom keys writes/clears only those keys (custom range and presets)', () => {
    const f = TestBed.createComponent(Session3aHostComponent);
    const h = f.componentInstance;
    h.createdMinKey.set('c_from');
    h.createdMaxKey.set('c_to');
    f.detectChanges();
    const el = f.nativeElement as HTMLElement;
    const th = s3aTh(el, 6);
    const trigger = th.querySelector('button') as HTMLButtonElement;

    trigger.click();
    f.detectChanges();
    const pickers = f.debugElement.queryAll(By.css('app-date-input'));
    expect(pickers.length).toBe(2);
    dtPickDate(pickers[0].nativeElement, '1405/02/10');
    f.detectChanges();
    s3aBtn(th, 'اعمال')!.click();
    f.detectChanges();
    const applied = s3aLast(h);
    expect(Object.keys(applied)).toEqual(['c_from']);
    expect(applied['c_from']).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(el.querySelector('[data-filter-chip][data-filter-key="created"]')?.textContent).toMatch(/از 1405\/02\/\d{2}/);

    trigger.click();
    f.detectChanges();
    s3aBtn(th, '۱ ساعت')!.click();
    f.detectChanges();
    expect(Object.keys(s3aLast(h))).toEqual(['c_from']);

    trigger.click();
    f.detectChanges();
    s3aBtn(th, 'پاک کردن')!.click();
    f.detectChanges();
    expect(s3aLast(h)).toEqual({});
  });

  it('3a-15: dateRangeValue "shamsi" hides relative/Gregorian presets and applyDateFilter never writes ISO', () => {
    const f = TestBed.createComponent(Session3aHostComponent);
    const h = f.componentInstance;
    h.dateMinKey.set('date_from');
    h.dateMaxKey.set('date_to');
    h.dateRangeValue.set('shamsi');
    f.detectChanges();
    const el = f.nativeElement as HTMLElement;
    const th = s3aTh(el, 1);
    (th.querySelector('button') as HTMLButtonElement).click();
    f.detectChanges();
    for (const label of ['همه', '۱ ساعت', '۳ ساعت', '۶ ساعت', 'امروز', 'دیروز']) {
      expect(s3aBtn(th, label)).toBeUndefined();
    }
    expect(s3aBtn(th, 'اعمال')).toBeDefined();

    const comp = s3aComp(f);
    comp.applyDateFilter('date', '1h', '۱ ساعت');
    comp.applyDateFilter('date', 'yesterday', 'دیروز');
    expect(h.filterEvents.length).toBe(0);
    expect(comp.filters['date_from']).toBeUndefined();
    expect(comp.filters['date_to']).toBeUndefined();

    // ISO default still shows presets
    const f2 = TestBed.createComponent(Session3aHostComponent);
    f2.detectChanges();
    const th2 = s3aTh(f2.nativeElement as HTMLElement, 1);
    (th2.querySelector('button') as HTMLButtonElement).click();
    f2.detectChanges();
    expect(s3aBtn(th2, '۱ ساعت')).toBeDefined();
  });

  it('3a-16: shamsi inputs: typing and clearing directly drives the emitted values (no stale draft shadowing)', () => {
    const f = TestBed.createComponent(Session3aHostComponent);
    const h = f.componentInstance;
    h.dateMinKey.set('date_from');
    h.dateMaxKey.set('date_to');
    h.dateRangeValue.set('shamsi');
    f.detectChanges();
    const el = f.nativeElement as HTMLElement;
    const th = s3aTh(el, 1);
    const trigger = th.querySelector('button') as HTMLButtonElement;
    const dateInputs = () => th.querySelectorAll('app-date-input input[type="text"]') as NodeListOf<HTMLInputElement>;

    trigger.click();
    f.detectChanges();
    const pickers = f.debugElement.queryAll(By.css('app-date-input'));
    dtPickDate(pickers[0].nativeElement, '1405/02/10');
    s3aType(dateInputs()[0], '1405/02/15');
    s3aType(dateInputs()[1], '1405/02/20');
    f.detectChanges();
    s3aBtn(th, 'اعمال')!.click();
    f.detectChanges();
    expect(s3aLast(h)).toEqual({ date_from: '1405/02/15', date_to: '1405/02/20' });

    trigger.click();
    f.detectChanges();
    expect(dateInputs()[0].value).toBe('1405/02/15');
    s3aType(dateInputs()[0], '');
    f.detectChanges();
    s3aBtn(th, 'اعمال')!.click();
    f.detectChanges();
    expect(s3aLast(h)).toEqual({ date_to: '1405/02/20' });

    trigger.click();
    f.detectChanges();
    s3aType(dateInputs()[1], '');
    f.detectChanges();
    s3aBtn(th, 'اعمال')!.click();
    f.detectChanges();
    expect(s3aLast(h)).toEqual({});
  });

  it('3a-17: ISO drafts: malformed dates never throw, outside ISO bounds render in the input and untouched bounds keep their raw value', () => {
    const f = TestBed.createComponent(Session3aHostComponent);
    const h = f.componentInstance;
    f.detectChanges();
    const el = f.nativeElement as HTMLElement;
    const th = s3aTh(el, 1);
    const trigger = th.querySelector('button') as HTMLButtonElement;
    const comp = s3aComp(f);

    comp.toggleFilterDropdown('date');
    comp.customDateStart = 'not-a-date';
    comp.customDateEnd = '2026-13-45';
    expect(() => comp.applyCustomDateRange('date')).not.toThrow();
    expect(h.filterEvents.length).toBe(0);
    f.detectChanges();

    const raw = '2026-04-30T08:15:00.000Z';
    h.filters.set({ date_after: raw });
    f.detectChanges();
    trigger.click();
    f.detectChanges();
    const inputs = th.querySelectorAll('app-date-input input[type="text"]') as NodeListOf<HTMLInputElement>;
    expect(inputs[0].value).toMatch(/^1405\/02\/\d{2}$/);
    expect(inputs[1].value).toBe('');
    dtPickDate(f.debugElement.queryAll(By.css('app-date-input'))[1].nativeElement, '1405/02/20');
    s3aBtn(th, 'اعمال')!.click();
    f.detectChanges();
    expect(s3aLast(h)['date_after']).toBe(raw);
    expect(s3aLast(h)['date_before']).toMatch(/^\d{4}-\d{2}-\d{2}T/);

    h.filters.set({ date_after: 'garbage' });
    f.detectChanges();
    trigger.click();
    f.detectChanges();
    const inputs2 = th.querySelectorAll('app-date-input input[type="text"]') as NodeListOf<HTMLInputElement>;
    expect(inputs2[0].value).toBe('');
    dtPickDate(f.debugElement.queryAll(By.css('app-date-input'))[1].nativeElement, '1405/02/20');
    s3aBtn(th, 'اعمال')!.click();
    f.detectChanges();
    expect(s3aLast(h)['date_after']).toBeUndefined();
    expect(s3aLast(h)['date_before']).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it('3a-18: outside filters sync updates text/number/_search inputs and opened range/date_range drafts', async () => {
    const f = TestBed.createComponent(Session3aHostComponent);
    const h = f.componentInstance;
    h.dateMinKey.set('date_from');
    h.dateMaxKey.set('date_to');
    h.dateRangeValue.set('shamsi');
    f.detectChanges();
    const el = f.nativeElement as HTMLElement;
    const noteInput = s3aTh(el, 4).querySelector('input') as HTMLInputElement;
    const qtyInput = s3aTh(el, 5).querySelector('input') as HTMLInputElement;
    const payeeSearch = s3aTh(el, 3).querySelector('input[type="text"]') as HTMLInputElement;

    h.filters.set({ note: 'abc', qty: 0 as any, payee_search: 'علی' });
    f.detectChanges();
    expect(noteInput.value).toBe('abc');
    expect(qtyInput.value).toBe('0');
    expect(payeeSearch.value).toBe('علی');
    expect(Array.from(el.querySelectorAll('[data-filter-chip]')).some(c => c.textContent?.includes('تعداد: 0'))).toBe(true);

    h.filters.set({});
    f.detectChanges();
    expect(noteInput.value).toBe('');
    expect(qtyInput.value).toBe('');
    expect(payeeSearch.value).toBe('');

    const amountTh = s3aTh(el, 0);
    (amountTh.querySelector('button') as HTMLButtonElement).click();
    f.detectChanges();
    h.filters.set({ amount_min: '7', amount_max: '9' });
    f.detectChanges();
    await f.whenStable();
    f.detectChanges();
    const rangeInputs = amountTh.querySelectorAll('input[type="number"]') as NodeListOf<HTMLInputElement>;
    expect(rangeInputs[0].value).toBe('7');
    expect(rangeInputs[1].value).toBe('9');

    const dateTh = s3aTh(el, 1);
    (dateTh.querySelector('button') as HTMLButtonElement).click();
    f.detectChanges();
    h.filters.set({ date_from: '1405/01/01', date_to: '1405/01/31' });
    f.detectChanges();
    const dateInputs = dateTh.querySelectorAll('app-date-input input[type="text"]') as NodeListOf<HTMLInputElement>;
    expect(dateInputs[0].value).toBe('1405/01/01');
    expect(dateInputs[1].value).toBe('1405/01/31');
    expect(h.filterEvents.length).toBe(0);
  });

  it('3a-19: outside filters cancel a pending onFilter debounce; global search uses its own timer', () => {
    const f = TestBed.createComponent(Session3aHostComponent);
    const h = f.componentInstance;
    f.detectChanges();
    vi.useFakeTimers();
    const el = f.nativeElement as HTMLElement;
    const noteInput = s3aTh(el, 4).querySelector('input') as HTMLInputElement;

    s3aType(noteInput, 'x');
    f.detectChanges();
    h.filters.set({ status: 'approved' });
    f.detectChanges();
    vi.advanceTimersByTime(500);
    expect(h.filterEvents.length).toBe(0);
    expect(noteInput.value).toBe('');

    const comp = s3aComp(f);
    const searches: string[] = [];
    const sub = comp.searchChanged.subscribe(v => searches.push(v));
    s3aType(noteInput, 'y');
    f.detectChanges();
    comp.onGlobalSearch({ target: { value: 'q' } } as unknown as Event);
    vi.advanceTimersByTime(500);
    expect(h.filterEvents).toEqual([{ status: 'approved', note: 'y' }]);
    expect(searches).toEqual(['q']);
    sub.unsubscribe();

    s3aType(noteInput, 'z');
    f.detectChanges();
    (el.querySelector('[data-filter-chip][data-filter-key="status"] button') as HTMLButtonElement).click();
    f.detectChanges();
    vi.advanceTimersByTime(500);
    expect(h.filterEvents.length).toBe(2);
    expect(s3aLast(h)).toEqual({ note: 'z' });
  });

  it('3a-20: chip labels follow late filterOptions and duplicate values render one chip', () => {
    const f = TestBed.createComponent(Session3aHostComponent);
    const h = f.componentInstance;
    h.statusOptions.set([]);
    h.payeeOptions.set([]);
    h.filters.set({ status: 'approved,approved', payee: 'reza' });
    f.detectChanges();
    const el = f.nativeElement as HTMLElement;
    const chipTexts = () => Array.from(el.querySelectorAll('[data-filter-chip]')).map(c => c.textContent?.trim() ?? '');

    expect(chipTexts().length).toBe(2);
    expect(chipTexts().some(t => t.includes('approved'))).toBe(true);

    h.statusOptions.set([{ label: 'تایید شده', value: 'approved' }]);
    h.payeeOptions.set([{ label: 'رضا رضایی', value: 'reza' }]);
    f.detectChanges();
    expect(chipTexts().some(t => t.includes('وضعیت: تایید شده'))).toBe(true);
    expect(chipTexts().some(t => t.includes('طرف‌حساب: رضا رضایی'))).toBe(true);
  });

  it('3a-21: indexOffset 0 wins over currentPage > 1 and indexOffset changes re-number rows', () => {
    const f = TestBed.createComponent(Session3aHostComponent);
    const h = f.componentInstance;
    h.showRowNumber.set(true);
    h.pageSize.set(10);
    h.currentPage.set(3);
    h.indexOffset.set(0);
    f.detectChanges();
    const el = f.nativeElement as HTMLElement;
    const nums = () => Array.from(el.querySelectorAll('tbody tr')).map(tr => tr.querySelector('td')?.textContent?.trim());
    expect(nums()).toEqual(['1', '2']);

    h.indexOffset.set(5);
    f.detectChanges();
    expect(nums()).toEqual(['6', '7']);

    h.indexOffset.set(null);
    f.detectChanges();
    expect(nums()).toEqual(['21', '22']);
  });

  it('3a-22: removing _search, range, date_range and text chips resets drafts and hides the strip when empty', async () => {
    const f = TestBed.createComponent(Session3aHostComponent);
    const h = f.componentInstance;
    f.detectChanges();
    const el = f.nativeElement as HTMLElement;
    const comp = s3aComp(f);

    h.filters.set({ payee_search: 'علی', amount_min: '5', amount_max: '9', date_after: '2026-04-30T08:15:00.000Z', note: 'abc' });
    f.detectChanges();
    expect(el.querySelectorAll('[data-filter-chip]').length).toBe(4);
    expect(comp.customRangeStart).toBe(5);
    expect(comp.customDateStartControl.value).toMatch(/^1405\/02\/\d{2}$/);

    const noteBtn = el.querySelector('[data-filter-chip][data-filter-key="note"] button') as HTMLButtonElement;
    expect(noteBtn.getAttribute('title')).toBe('حذف فیلتر یادداشت: abc');
    expect(noteBtn.getAttribute('aria-label')).toBe('حذف فیلتر یادداشت: abc');

    const remove = (key: string) => {
      (el.querySelector(`[data-filter-chip][data-filter-key="${key}"] button`) as HTMLButtonElement).click();
      f.detectChanges();
    };
    remove('payee_search');
    expect(s3aLast(h)['payee_search']).toBeUndefined();
    expect((s3aTh(el, 3).querySelector('input[type="text"]') as HTMLInputElement).value).toBe('');

    remove('amount');
    expect(s3aLast(h)['amount_min']).toBeUndefined();
    expect(s3aLast(h)['amount_max']).toBeUndefined();
    expect(comp.customRangeStart).toBeNull();
    expect(comp.customRangeEnd).toBeNull();

    remove('date');
    expect(s3aLast(h)['date_after']).toBeUndefined();
    expect(comp.customDateStartControl.value).toBe('');
    expect(comp.customDateStart).toBe('');

    remove('note');
    expect(s3aLast(h)).toEqual({});
    expect((s3aTh(el, 4).querySelector('input') as HTMLInputElement).value).toBe('');
    expect(el.querySelector('[data-active-filter-chips]')).toBeNull();
    expect(h.filterEvents.length).toBe(4);
  });

  it('3a-23: undeclared keys never render raw English chips and showFilterChips=false hides the strip', () => {
    const f = TestBed.createComponent(Session3aHostComponent);
    const h = f.componentInstance;
    h.filters.set({ col_badge: 'x', foo: 'bar', my_tag: 'urgent' });
    f.detectChanges();
    const el = f.nativeElement as HTMLElement;
    expect(el.querySelector('[data-active-filter-chips]')).toBeNull();
    expect(el.textContent).not.toContain('col_badge');

    h.filters.set({ status: 'approved' });
    f.detectChanges();
    expect(el.querySelector('[data-active-filter-chips]')).not.toBeNull();

    h.showFilterChips.set(false);
    f.detectChanges();
    expect(el.querySelector('[data-active-filter-chips]')).toBeNull();
  });

  it('3a-24: a range column mounted after filters were set syncs its draft via columnDefs.changes', () => {
    const f = TestBed.createComponent(Session3aHostComponent);
    const h = f.componentInstance;
    h.filters.set({ late_min: '3' });
    f.detectChanges();
    const comp = s3aComp(f);
    expect(comp.customRangeStart).toBeNull();

    h.showLateRange.set(true);
    f.detectChanges();
    expect(comp.customRangeStart).toBe(3);
  });

  it('3a-25: the active filter chip strip is off by default so existing pages do not change', () => {
    const f = TestBed.createComponent(DataTableComponent);
    expect(f.componentInstance.showFilterChips).toBe(false);
    expect(f.componentInstance.resetIncludesZoom).toBe(true);
    expect(f.componentInstance.minVisibleColumns).toEqual([]);
  });

  it('3a-26: zoomMin, zoomMax and zoomStep bound the zoom; defaults keep 0.5..2.0 step 0.1', () => {
    const f = TestBed.createComponent(Session3aHostComponent);
    f.detectChanges();
    const comp = s3aComp(f);
    comp.zoomIn();
    expect(comp.zoomScale).toBe(1.1);
    comp.zoomScale = 1;
    comp.zoomMin = 0.75;
    comp.zoomMax = 1.2;
    comp.zoomStep = 0.05;
    for (let i = 0; i < 10; i++) comp.zoomIn();
    expect(comp.zoomScale).toBe(1.2);
    for (let i = 0; i < 20; i++) comp.zoomOut();
    expect(comp.zoomScale).toBe(0.75);
  });

  it('3a-27: resetIncludesZoom=false keeps zoom out of hasCustomView and resetView', () => {
    const f = TestBed.createComponent(Session3aHostComponent);
    f.detectChanges();
    const comp = s3aComp(f);
    comp.resetIncludesZoom = false;
    comp.zoomScale = 1.1;
    expect(comp.hasCustomView).toBe(false);
    comp.sort = { key: 'amount', direction: 'desc' };
    expect(comp.hasCustomView).toBe(true);
    comp.resetView();
    expect(comp.zoomScale).toBe(1.1);
    expect(comp.sort.key).toBeNull();
  });

  it('3a-28: firstSortDirection sets the first click direction; default stays asc and a second click flips it', () => {
    const f = TestBed.createComponent(Session3aHostComponent);
    f.detectChanges();
    const comp = s3aComp(f);
    comp.handleSort('note');
    expect(comp.sort).toEqual({ key: 'note', direction: 'asc' });
    comp.allColumns.find(c => c.key === 'amount')!.firstSortDirection = 'desc';
    comp.handleSort('amount');
    expect(comp.sort).toEqual({ key: 'amount', direction: 'desc' });
    comp.handleSort('amount');
    expect(comp.sort).toEqual({ key: 'amount', direction: 'asc' });
  });

  it('3a-29: minVisibleColumns survive unchecking select-all; default hides every column', () => {
    const f = TestBed.createComponent(Session3aHostComponent);
    f.detectChanges();
    const comp = s3aComp(f);
    const uncheck = { target: { checked: false } } as unknown as Event;
    comp.toggleAllColumns(uncheck);
    expect(comp.visibleColumns).toEqual([]);
    comp.minVisibleColumns = ['amount', 'date'];
    comp.toggleAllColumns(uncheck);
    expect(comp.visibleColumns).toEqual(['amount', 'date']);
  });

  it('3b-1: the three-step header tick; in "all" mode rows of later pages also show as selected', () => {
    const f = TestBed.createComponent(Session3aHostComponent);
    f.detectChanges();
    const comp = s3aComp(f);
    comp.selectable = true;

    comp.cycleMasterSelection();
    expect(comp.selectionMode).toBe('page');
    comp.cycleMasterSelection();
    expect(comp.selectionMode).toBe('all');
    expect(comp.isRowSelected({ id: 500 })).toBe(true);
    comp.cycleMasterSelection();
    expect(comp.selectionMode).toBe('none');
    expect(comp.isRowSelected({ id: 500 })).toBe(false);
    expect(comp.selectedIds.size).toBe(0);
  });
  it('3c-1: framed default keeps the table frame; framed false drops border, rounding and shadow', () => {
    const f = TestBed.createComponent(FrameAlignHostComponent);
    f.detectChanges();
    const root = () => f.nativeElement.querySelector('app-data-table > div') as HTMLElement;
    expect(root().classList.contains('border')).toBe(true);
    expect(root().classList.contains('rounded-2xl')).toBe(true);
    expect(root().classList.contains('shadow-sm')).toBe(true);
    f.componentInstance.framed.set(false);
    f.detectChanges();
    expect(root().classList.contains('border')).toBe(false);
    expect(root().classList.contains('rounded-2xl')).toBe(false);
    expect(root().classList.contains('shadow-sm')).toBe(false);
  });

  it('3c-1: align center centres only that column head; the default head stays right-aligned', () => {
    const f = TestBed.createComponent(FrameAlignHostComponent);
    f.detectChanges();
    const heads = Array.from(f.nativeElement.querySelectorAll('thead tr:first-child th')) as HTMLElement[];
    const name = heads.find(h => h.textContent!.includes('نام'))!;
    const state = heads.find(h => h.textContent!.includes('وضعیت'))!;
    expect(name.classList.contains('text-right')).toBe(true);
    expect(name.classList.contains('text-center')).toBe(false);
    expect(state.classList.contains('text-center')).toBe(true);
    expect(state.classList.contains('text-right')).toBe(false);
    expect((state.querySelector('div') as HTMLElement).classList.contains('justify-center')).toBe(true);
    const amt = heads.find(h => h.textContent!.includes('مبلغ'))!;
    expect(amt.classList.contains('text-left')).toBe(true);
    expect(amt.classList.contains('text-right')).toBe(false);
    expect((amt.querySelector('div') as HTMLElement).classList.contains('justify-end')).toBe(true);
  });

  it('3c-3: headTemplate renders the page template in the head instead of the label and it stays clickable', () => {
    const f = TestBed.createComponent(FrameAlignHostComponent);
    f.detectChanges();
    const heads = Array.from(f.nativeElement.querySelectorAll('thead tr:first-child th')) as HTMLElement[];
    const pick = heads.find(h => h.querySelector('[data-pick-all]'))!;
    expect(pick).toBeTruthy();
    expect(pick.textContent).not.toContain('انتخاب');
    const box = pick.querySelector('[data-pick-all]') as HTMLInputElement;
    expect(box.parentElement!.classList.contains('pointer-events-auto')).toBe(true);
    box.click();
    expect(f.componentInstance.headTicks).toBe(1);
  });

  it('3c-3: rowKeyboard off keeps rows out of the tab order; on gives tabindex 0 and Enter on the row emits rowClick', () => {
    const f = TestBed.createComponent(FrameAlignHostComponent);
    f.detectChanges();
    const row = () => f.nativeElement.querySelector('tbody tr') as HTMLElement;
    expect(row().hasAttribute('tabindex')).toBe(false);
    row().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(f.componentInstance.clicked).toEqual([]);
    f.componentInstance.rowKeyboard.set(true);
    f.detectChanges();
    expect(row().getAttribute('tabindex')).toBe('0');
    row().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(f.componentInstance.clicked).toEqual([1]);
  });

  it('3c-3 review: rowKeyboard on adds a visible focus ring to the row; off adds none', () => {
    const f = TestBed.createComponent(FrameAlignHostComponent);
    f.detectChanges();
    const row = () => f.nativeElement.querySelector('tbody tr') as HTMLElement;
    expect(row().classList.contains('focus-visible:ring-2')).toBe(false);
    f.componentInstance.rowKeyboard.set(true);
    f.detectChanges();
    expect(row().classList.contains('focus-visible:ring-2')).toBe(true);
    expect(row().classList.contains('focus-visible:ring-indigo-500')).toBe(true);
  });

  it('3c-3: with rowKeyboard on, Enter on a button inside the row does not emit rowClick', () => {
    const f = TestBed.createComponent(FrameAlignHostComponent);
    f.componentInstance.rowKeyboard.set(true);
    f.detectChanges();
    const inner = f.nativeElement.querySelector('tbody tr [data-inner]') as HTMLElement;
    inner.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(f.componentInstance.clicked).toEqual([]);
  });

  describe('3c-6: groupBy', () => {
    const headers = (f: ComponentFixture<GroupHostComponent>) =>
      Array.from(f.nativeElement.querySelectorAll('tbody tr[data-table-group-header]')) as HTMLElement[];
    const dataRows = (f: ComponentFixture<GroupHostComponent>) =>
      Array.from(f.nativeElement.querySelectorAll('tbody tr:not([data-table-group-header])')) as HTMLElement[];

    it('3c-6: without groupBy the table has no group header and keeps the data order', () => {
      const f = TestBed.createComponent(GroupHostComponent);
      f.componentInstance.groupBy.set(null);
      f.detectChanges();
      expect(headers(f).length).toBe(0);
      expect(dataRows(f).map(r => r.querySelector('[data-name]')!.textContent!.trim())).toEqual(['a', 'b', 'c', 'd']);
    });

    it('3c-6: one header per key in first-appearance order, rows of a group kept together and stable', () => {
      const f = TestBed.createComponent(GroupHostComponent);
      f.detectChanges();
      expect(headers(f).map(h => h.textContent!.trim())).toEqual(['g:7:2', 'g:null:1', 'g:3:1']);
      expect(dataRows(f).map(r => r.querySelector('[data-name]')!.textContent!.trim())).toEqual(['a', 'c', 'b', 'd']);
    });

    it('3c-6: header colspan equals all visible columns including select, row number and actions', () => {
      const f = TestBed.createComponent(GroupHostComponent);
      f.detectChanges();
      const td = headers(f)[0].querySelector('td') as HTMLElement;
      // select + row number + 2 columns + actions
      expect(td.getAttribute('colspan')).toBe('5');
      expect(dataRows(f)[0].querySelectorAll('td').length).toBe(5);
    });

    it('3c-6: index passed to cell templates and row numbers count only data rows', () => {
      const f = TestBed.createComponent(GroupHostComponent);
      f.detectChanges();
      expect(dataRows(f).map(r => r.querySelector('[data-idx]')!.textContent!.trim())).toEqual(['0', '1', '2', '3']);
      expect(dataRows(f).map(r => (r.querySelectorAll('td')[1] as HTMLElement).textContent!.trim())).toEqual(['1', '2', '3', '4']);
    });

    it('3c-6: groupOrder puts the null group first, then the given order', () => {
      const f = TestBed.createComponent(GroupHostComponent);
      f.componentInstance.groupOrder.set((a, b) => (a === null ? -1 : b === null ? 1 : Number(b) - Number(a)));
      f.detectChanges();
      expect(headers(f).map(h => h.textContent!.trim())).toEqual(['g:null:1', 'g:7:2', 'g:3:1']);
      expect(dataRows(f).map(r => r.querySelector('[data-name]')!.textContent!.trim())).toEqual(['b', 'a', 'c', 'd']);
    });

    it('3c-6: without a groupHeader template the key itself is shown', () => {
      const f = TestBed.createComponent(GroupPlainHostComponent);
      f.detectChanges();
      const hs = Array.from(f.nativeElement.querySelectorAll('tbody tr[data-table-group-header]')) as HTMLElement[];
      expect(hs.map(h => h.textContent!.trim())).toEqual(['x', 'y']);
    });

    it('3c-6: groupCollapsible off: no toggle button and rows keep their plain look', () => {
      const f = TestBed.createComponent(GroupHostComponent);
      f.detectChanges();
      expect(f.nativeElement.querySelector('[data-group-toggle]')).toBeNull();
      expect(dataRows(f).length).toBe(4);
      expect(headers(f)[0].className).toContain('bg-surface-muted');
      expect(dataRows(f)[0].className).not.toContain('inset_-4px');
    });

    it('3c-6: groupCollapsible: groups start closed, toggle opens and closes them, rows get the group band', () => {
      const f = TestBed.createComponent(GroupHostComponent);
      f.componentInstance.collapsible.set(true);
      f.componentInstance.headerWhen.set((k: any) => k !== null);
      f.detectChanges();
      // دو گروه سرگروه‌دار بسته‌اند؛ ردیف تکیِ بی سرگروه دیده می‌شود و نوار ندارد
      expect(headers(f).map(h => h.textContent!.trim())).toEqual(['g:7:2', 'g:3:1']);
      expect(dataRows(f).map(r => r.querySelector('[data-name]')!.textContent!.trim())).toEqual(['b']);
      expect(dataRows(f)[0].className).not.toContain('inset_-4px');
      expect(headers(f)[0].className).toContain('bg-indigo-100');
      const toggle = headers(f)[0].querySelector('[data-group-toggle]') as HTMLButtonElement;
      expect(toggle.getAttribute('aria-expanded')).toBe('false');
      expect(toggle.getAttribute('aria-label')).toBe('باز کردن گروه');
      toggle.click();
      f.detectChanges();
      expect(dataRows(f).map(r => r.querySelector('[data-name]')!.textContent!.trim())).toEqual(['a', 'c', 'b']);
      expect(dataRows(f)[0].className).toContain('inset_-4px');
      expect(dataRows(f)[0].className).toContain('bg-indigo-50/80');
      expect(toggle.getAttribute('aria-expanded')).toBe('true');
      // شمارهٔ ردیف همان شمارهٔ ردیف در کل صفحه می‌ماند
      expect(dataRows(f).map(r => (r.querySelectorAll('td')[1] as HTMLElement).textContent!.trim())).toEqual(['1', '2', '3']);
      toggle.click();
      f.detectChanges();
      expect(dataRows(f).map(r => r.querySelector('[data-name]')!.textContent!.trim())).toEqual(['b']);
    });

    it('3c-6: groupCollapsible: an open group stays open after the data is reloaded', () => {
      const f = TestBed.createComponent(GroupHostComponent);
      f.componentInstance.collapsible.set(true);
      f.detectChanges();
      (headers(f)[0].querySelector('[data-group-toggle]') as HTMLButtonElement).click();
      f.detectChanges();
      f.componentInstance.data = f.componentInstance.data.map(r => ({ ...r }));
      f.detectChanges();
      expect(dataRows(f).map(r => r.querySelector('[data-name]')!.textContent!.trim())).toEqual(['a', 'c']);
    });
  });

  describe('fixed column-filter panel position', () => {
    const dtOf = () => fixture.debugElement.query(By.directive(DataTableComponent)).componentInstance as DataTableComponent;
    const fakeEvent = (rect: Partial<DOMRect>) => {
      const btn = document.createElement('button');
      btn.getBoundingClientRect = () => ({ width: 40, height: 20, top: 0, left: 0, x: 0, y: 0, toJSON: () => ({}), ...rect } as DOMRect);
      return { currentTarget: btn, target: btn } as unknown as MouseEvent;
    };
    let widthSpy: { mockRestore(): void }, heightSpy: { mockRestore(): void };

    beforeEach(() => {
      widthSpy = vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(1000);
      heightSpy = vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(800);
    });
    afterEach(() => { widthSpy.mockRestore(); heightSpy.mockRestore(); });

    it('the scroll wrapper is not a container (no containing block for fixed panels)', () => {
      const wrap = element.querySelector('table')!.parentElement!;
      expect(wrap.className).not.toContain('container-type');
    });

    it('places the panel under the button in viewport px at zoom 1', () => {
      const dt = dtOf();
      dt.zoomScale = 1;
      dt.toggleFilterDropdown('title', fakeEvent({ bottom: 100, right: 900 }));
      expect(dt.filterDropdownTop).toBe(104);
      expect(dt.filterDropdownRight).toBe(100);
    });

    it('divides top/right by the zoom factor when the table is zoomed', () => {
      const dt = dtOf();
      dt.zoomScale = 2;
      dt.toggleFilterDropdown('title', fakeEvent({ bottom: 100, right: 900 }));
      expect(dt.filterDropdownTop).toBe(52);
      expect(dt.filterDropdownRight).toBe(50);
    });

    it('keeps the absolute fallback when the button has no rect (jsdom)', () => {
      const dt = dtOf();
      dt.toggleFilterDropdown('title', fakeEvent({ width: 0, height: 0 }));
      expect(dt.activeFilterDropdown).toBe('title');
      expect(dt.filterDropdownTop).toBeNull();
    });

    it('closes an open fixed panel on window scroll and resize, not on scroll inside the panel', () => {
      const dt = dtOf();
      dt.toggleFilterDropdown('title', fakeEvent({ bottom: 100, right: 900 }));
      const inside = document.createElement('div');
      inside.setAttribute('data-filter-panel', '');
      document.body.appendChild(inside);
      inside.dispatchEvent(new Event('scroll'));
      window.dispatchEvent(new Event('scroll'));
      inside.remove();
      // رویداد scroll پنجره target=window دارد؛ پنل بسته می‌شود
      expect(dt.activeFilterDropdown).toBeNull();

      dt.toggleFilterDropdown('title', fakeEvent({ bottom: 100, right: 900 }));
      expect(dt.activeFilterDropdown).toBe('title');
      window.dispatchEvent(new Event('resize'));
      expect(dt.activeFilterDropdown).toBeNull();
    });

    it('does not close on scroll that starts inside the panel', () => {
      const dt = dtOf();
      dt.toggleFilterDropdown('title', fakeEvent({ bottom: 100, right: 900 }));
      const inside = document.createElement('div');
      inside.setAttribute('data-filter-panel', '');
      document.body.appendChild(inside);
      inside.dispatchEvent(new Event('scroll', { bubbles: false }));
      inside.remove();
      expect(dt.activeFilterDropdown).toBe('title');
    });
  });
});

@Component({
  standalone: true,
  imports: [DataTableComponent, TableColumnDirective],
  template: `
    <app-data-table [data]="data" [showHeader]="false" [showFilters]="false" [showPagination]="false"
      [selectable]="true" [showRowNumber]="true" [hasActions]="true"
      [groupBy]="groupBy()" [groupOrder]="groupOrder()" [groupCollapsible]="collapsible()" [groupHeaderWhen]="headerWhen()">
      <ng-template #groupHeader let-key let-count="count"><span>g:{{ key === null ? 'null' : key }}:{{ count }}</span></ng-template>
      <ng-template appTableCol="name" label="نام" [sortable]="false" [filterable]="false" let-row let-i="index"><span data-name>{{ row.name }}</span><span data-idx>{{ i }}</span></ng-template>
      <ng-template appTableCol="st" label="صورت" [sortable]="false" [filterable]="false" let-row>{{ row.st }}</ng-template>
      <ng-template #rowActions let-row><span>-</span></ng-template>
    </app-data-table>
  `,
})
class GroupHostComponent {
  data = [
    { id: 1, name: 'a', st: 7 },
    { id: 2, name: 'b', st: null },
    { id: 3, name: 'c', st: 7 },
    { id: 4, name: 'd', st: 3 },
  ];
  groupBy = signal<((row: any) => string | number | null) | null>((row: any) => row.st);
  groupOrder = signal<((a: string | number | null, b: string | number | null) => number) | null>(null);
  collapsible = signal(false);
  headerWhen = signal<((key: string | number | null) => boolean) | null>(null);
}

@Component({
  standalone: true,
  imports: [DataTableComponent, TableColumnDirective],
  template: `
    <app-data-table [data]="data" [showHeader]="false" [showFilters]="false" [showPagination]="false" [groupBy]="byKind">
      <ng-template appTableCol="name" label="نام" [sortable]="false" [filterable]="false" let-row>{{ row.name }}</ng-template>
    </app-data-table>
  `,
})
class GroupPlainHostComponent {
  data = [{ id: 1, name: 'a', k: 'x' }, { id: 2, name: 'b', k: 'y' }];
  byKind = (row: any) => row.k;
}

@Component({
  standalone: true,
  imports: [DataTableComponent, TableColumnDirective],
  template: `
    <ng-template #pickHead><input type="checkbox" data-pick-all (change)="headTicks = headTicks + 1" aria-label="انتخاب همه" /></ng-template>
    <app-data-table [data]="data" [showHeader]="false" [showFilters]="false" [showPagination]="false" [framed]="framed()"
      [rowKeyboard]="rowKeyboard()" (rowClick)="clicked.push($event.id)">
      <ng-template appTableCol="pick" [headTemplate]="pickHead" label="انتخاب" [sortable]="false" [filterable]="false" let-row><span>-</span></ng-template>
      <ng-template appTableCol="name" label="نام" [sortable]="false" [filterable]="false" let-row><button type="button" data-inner>{{ row.name }}</button></ng-template>
      <ng-template appTableCol="state" align="center" label="وضعیت" [sortable]="false" [filterable]="false" let-row>{{ row.state }}</ng-template>
      <ng-template appTableCol="amt" align="end" label="مبلغ" [sortable]="false" [filterable]="false" let-row>{{ row.id }}</ng-template>
    </app-data-table>
  `,
})
class FrameAlignHostComponent {
  data = [{ id: 1, name: 'الف', state: 'فعال' }];
  framed = signal(true);
  rowKeyboard = signal(false);
  clicked: number[] = [];
  headTicks = 0;
}

@Component({
  standalone: true,
  imports: [CommonModule, DataTableComponent, TableColumnDirective],
  template: `
    <app-data-table [data]="data()" [tableName]="tableName()">
      <ng-template appTableCol="name" label="نام" [editable]="editable()" let-value="value">
        <span>{{ value }}</span>
      </ng-template>
    </app-data-table>
  `,
})
class InlineDraftHostComponent {
  data = signal<any[]>([{ id: 1, name: 'اول' }, { id: 2, name: 'دوم' }]);
  tableName = signal('draft_tbl');
  editable = signal(true);
}

describe('DataTableComponent inline-edit draft (no beforeunload prompt)', () => {
  const fresh = () => [{ id: 1, name: 'اول' }, { id: 2, name: 'دوم' }];

  beforeEach(async () => {
    Object.defineProperty(globalThis, 'localStorage', { value: createStorageMock(), configurable: true, writable: true });
    await TestBed.configureTestingModule({
      imports: [InlineDraftHostComponent],
      providers: [
        provideRouter([]),
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: TableViewApiService, useValue: { getAll: vi.fn().mockReturnValue(of([])) } },
        { provide: AuthService, useValue: { user: () => ({ id: 7 }) } },
      ],
    }).compileComponents();
  });

  afterEach(() => TestBed.resetTestingModule());

  function open(setup?: (h: InlineDraftHostComponent) => void) {
    const f = TestBed.createComponent(InlineDraftHostComponent);
    setup?.(f.componentInstance);
    f.detectChanges();
    const dt = f.debugElement.query(By.directive(DataTableComponent)).componentInstance as DataTableComponent;
    return { f, dt };
  }

  it('an unsaved cell edit comes back on the fresh rows after leaving the page', () => {
    const a = open();
    expect((a.dt as any).unloadNotification).toBeUndefined();
    a.dt.onCellChange(a.dt.data[0], 'name', 'ویرایش‌شده');
    a.f.destroy();

    const b = open();
    expect(b.dt.data[0].name).toBe('ویرایش‌شده');
    expect(b.dt.pendingChanges.size).toBe(1);
    expect(b.dt.editDraft?.restored()).toBe(true);
    b.dt.undo();
    expect(b.dt.data[0].name).toBe('اول');
  });

  it('an edit on a row not loaded yet waits until that row arrives', () => {
    const a = open();
    a.dt.onCellChange(a.dt.data[1], 'name', 'دوم تازه');
    a.f.destroy();

    const b = open(h => h.data.set([{ id: 1, name: 'اول' }]));
    expect(b.dt.pendingChanges.size).toBe(0);
    b.f.componentInstance.data.set(fresh());
    b.f.detectChanges();
    expect(b.dt.data[1].name).toBe('دوم تازه');
    expect(b.dt.pendingChanges.size).toBe(1);
  });

  it('saved edits leave no draft behind once the server accepted them', () => {
    const a = open();
    a.dt.onCellChange(a.dt.data[0], 'name', 'ثبت‌شده');
    a.dt.confirmUpdate();
    a.dt.bulkUpdateSaved();
    a.f.destroy();

    const b = open();
    expect(b.dt.data[0].name).toBe('اول');
    expect(b.dt.pendingChanges.size).toBe(0);
    expect(b.dt.editDraft?.restored()).toBe(false);
  });

  it('a failed save keeps the edits in the draft and marks the rows unsaved again', () => {
    const a = open();
    a.dt.onCellChange(a.dt.data[0], 'name', 'ثبت‌نشده');
    a.dt.confirmUpdate();
    expect(a.dt.pendingChanges.size).toBe(0);
    a.dt.bulkUpdateFailed();
    expect(a.dt.pendingChanges.size).toBe(1);
    a.f.destroy();

    const b = open();
    expect(b.dt.data[0].name).toBe('ثبت‌نشده');
    expect(b.dt.pendingChanges.size).toBe(1);
    expect(b.dt.editDraft?.restored()).toBe(true);
  });

  it('a table without inline edit or without tableName keeps no draft', () => {
    expect(open(h => h.editable.set(false)).dt.editDraft).toBeNull();
    expect(open(h => h.tableName.set('')).dt.editDraft).toBeNull();
  });
});
