// @vitest-environment jsdom
import '@angular/compiler';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { ComponentFixture, TestBed, getTestBed } from '@angular/core/testing';
import { BrowserTestingModule, platformBrowserTesting } from '@angular/platform-browser/testing';
import { DeepSyncModalComponent, DeepSyncSectionView } from './deep-sync-modal.component';
import { getModuleRegistry, WhFrontendModule } from '../../../core/modules/module-registry.service';
import { DeepSyncSectionSpec } from '../../../core/modules/module-contract';
import { fakeModule, useFakeModules } from '../../../core/modules/testing/fake-modules';

try {
  getTestBed().initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
} catch {}

const OPEN = { isOpen: { currentValue: true, previousValue: false, firstChange: true, isFirstChange: () => true } };

const QA_SECTION: DeepSyncSectionSpec = {
  scope: 'qa_mod', order: 30, tabLabel: 'ماژول آزمون', icon: 'package',
  sectionTitle: 'فهرست آزمون', opsSectionTitle: 'هدف‌های ماژول آزمون',
  bannerTitle: 'انتخاب هدف‌های آزمون', bannerDescription: 'توضیح آزمون',
  emptyText: 'هدفی یافت نشد.', selectAllLabel: 'انتخاب همه هدف‌ها', clearAllLabel: 'لغو انتخاب هدف‌ها',
  itemLabel: 'هدف', summaryLabel: 'آزمون', accent: 'emerald',
  loadItems: async () => [{ id: 7, name: 'هدف هفت' }]
};

function toView(spec: DeepSyncSectionSpec, items: { id: number; name: string }[]): DeepSyncSectionView {
  const { loadItems, initialItems, preselectId, ...view } = spec;
  return { ...view, items };
}

/** بخش‌های deepSync ماژول‌های رجیستری به ترتیب order */
function registrySections(): DeepSyncSectionSpec[] {
  return getModuleRegistry().getAllModules()
    .map(m => m.extensions?.userMenu?.deepSync)
    .filter((d): d is DeepSyncSectionSpec => !!d)
    .sort((a, b) => a.order - b.order);
}

describe('Deep update sections from module userMenu extensions (step 6, session 28)', () => {
  let fixture: ComponentFixture<DeepSyncModalComponent>;
  let component: DeepSyncModalComponent;
  let originalModules: WhFrontendModule[];
  let originalInstalled: string[];

  beforeEach(async () => {
    originalModules = [...getModuleRegistry().getAllModules()];
    originalInstalled = getModuleRegistry().getInstalledCodes();
    await TestBed.configureTestingModule({ imports: [DeepSyncModalComponent] }).compileComponents();
    fixture = TestBed.createComponent(DeepSyncModalComponent);
    component = fixture.componentInstance;
  });

  afterEach(() => {
    (getModuleRegistry() as any).modules = originalModules;
    getModuleRegistry().setInstalledModules(originalInstalled);
    TestBed.resetTestingModule();
  });

  it('2. sections of every registered module come in their declared order, each as its own tab in the operations context', () => {
    const section = (scope: string, order: number, tabLabel: string): DeepSyncSectionSpec => ({ ...QA_SECTION, scope, order, tabLabel });
    // registered out of order on purpose: the order field decides, not the registration sequence
    const restore = useFakeModules(
      fakeModule('qa_mod', { extensions: { userMenu: { deepSync: QA_SECTION } } }),
      fakeModule('alpha', { extensions: { userMenu: { deepSync: section('alpha', 10, 'TAB-ALPHA') } } }),
      fakeModule('beta', { extensions: { userMenu: { deepSync: section('beta', 20, 'TAB-BETA') } } }),
      fakeModule('no_section'),
    );
    try {
      const secs = registrySections();
      expect(secs.map(s => s.scope)).toEqual(['alpha', 'beta', 'qa_mod']);

      component.contextMode = 'operations';
      component.sections = secs.map(s => toView(s, [{ id: 1, name: 'x' }]));
      component.isOpen = true;
      component.ngOnChanges(OPEN);
      fixture.detectChanges();

      const labels = (Array.from(fixture.nativeElement.querySelectorAll('button')) as HTMLButtonElement[]).map(b => b.textContent || '');
      expect(labels.some(t => t.includes('TAB-ALPHA'))).toBe(true);
      expect(labels.some(t => t.includes('TAB-BETA'))).toBe(true);
      expect(labels.some(t => t.includes(QA_SECTION.tabLabel))).toBe(true);
      expect(fixture.nativeElement.querySelectorAll('.grid > div').length).toBe(3);
    } finally {
      restore();
    }
  });

  it('3. selecting ids in the qa_mod section emits them under idsByScope.qa_mod', () => {
    component.contextMode = 'operations';
    component.sections = [toView(QA_SECTION, [{ id: 7, name: 'هدف هفت' }, { id: 8, name: 'هدف هشت' }])];
    component.isOpen = true;
    component.ngOnChanges(OPEN);
    fixture.detectChanges();

    let emitted: any = null;
    component.startSyncMulti.subscribe(v => (emitted = v));
    const cards = fixture.nativeElement.querySelectorAll('.grid > div');
    cards[1].dispatchEvent(new MouseEvent('click'));
    fixture.detectChanges();
    component.confirm();

    expect(emitted).toEqual({ warehouseIds: [], projectIds: [], idsByScope: { qa_mod: [8] } });
  });

  it('4. with no deepSync contribution the dialog shows no section', () => {
    component.contextMode = 'operations';
    component.sections = [];
    component.isOpen = true;
    component.ngOnChanges(OPEN);
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelectorAll('.grid').length).toBe(0);
    expect(component.totalSelectedCount()).toBe(0);
    const submit = (Array.from(fixture.nativeElement.querySelectorAll('button')) as HTMLButtonElement[])
      .find(b => b.textContent?.includes('شروع بروزرسانی'));
    expect(submit?.disabled).toBe(true);
  });

  it('5. a single-scope context shows that section\'s banner, title and empty text', () => {
    component.contextMode = 'qa_mod';
    component.sections = [toView(QA_SECTION, [])];
    component.isOpen = true;
    component.ngOnChanges(OPEN);
    fixture.detectChanges();

    const text = fixture.nativeElement.textContent || '';
    expect(fixture.nativeElement.querySelector('h3')?.textContent).toContain('انتخاب هدف‌های آزمون');
    expect(text).toContain('فهرست آزمون');
    expect(text).toContain('هدفی یافت نشد.');
    expect(text).not.toContain('کل سازمان');
  });
});
