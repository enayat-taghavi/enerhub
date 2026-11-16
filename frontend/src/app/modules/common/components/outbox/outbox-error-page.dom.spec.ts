// @vitest-environment jsdom
import '@angular/compiler';
import { describe, it, expect, beforeEach, beforeAll, afterEach, vi } from 'vitest';
import { ComponentFixture, TestBed, getTestBed } from '@angular/core/testing';
import { BrowserTestingModule, platformBrowserTesting } from '@angular/platform-browser/testing';
import { ɵresolveComponentResources } from '@angular/core';
import { ActivatedRoute, provideRouter, Router } from '@angular/router';
import * as fs from 'fs';
import * as path from 'path';

import { OutboxErrorPageComponent, isTechnicalOutboxKey } from './outbox-error-page';
import { OfflineSyncService } from '../../../../core/services/offline-sync.service';
import { ConfirmDialogService } from '../../../../shared/components/confirm-dialog/confirm-dialog.component';
import { ActiveCompanyService } from '../../../../core/services/active-company.service';
import { StateService } from '../../../../core/services/state.service';
import { SyncErrorEntry } from '../../../../core/services/offline-db';

try {
  getTestBed().initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
} catch {}

describe('OutboxErrorPageComponent: DOM (Vitest + JSDOM)', () => {
  let fixture: ComponentFixture<OutboxErrorPageComponent>;
  let sync: any;
  let confirm: { open: ReturnType<typeof vi.fn> };
  let nav: ReturnType<typeof vi.spyOn>;
  let entry: SyncErrorEntry;

  beforeAll(async () => {
    await ɵresolveComponentResources(async (url) => {
      const localPath = path.resolve(__dirname, path.basename(url));
      return fs.existsSync(localPath) ? fs.readFileSync(localPath, 'utf-8') : '';
    });
  });

  async function create(): Promise<void> {
    fixture = TestBed.createComponent(OutboxErrorPageComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  beforeEach(async () => {
    entry = {
      id: 9, method: 'POST', url: '/api/petty-cash-transactions/', appScope: 'finance', companyId: '7',
      body: { title: 'خرید', amount: 1000, company: 7, sync_id: 'abc', attachment_upload_id: 'u1', owner_id: 3, flag: true },
      statusCode: 400, serverMessage: 'داده نامعتبر', failedAt: 1700000000000, dismissed: 0,
      serverResponse: { amount: ['مبلغ از سقف بیشتر است'] },
    } as SyncErrorEntry;
    confirm = { open: vi.fn().mockResolvedValue(true) };
    sync = {
      getAllErrors: vi.fn(async () => [entry]),
      retryError: vi.fn().mockResolvedValue(undefined),
      deleteError: vi.fn().mockResolvedValue(undefined),
    };
    TestBed.resetTestingModule();
    await TestBed.configureTestingModule({
      imports: [OutboxErrorPageComponent],
      providers: [
        provideRouter([]),
        { provide: OfflineSyncService, useValue: sync },
        { provide: ConfirmDialogService, useValue: confirm },
        { provide: ActiveCompanyService, useValue: { availableCompanies: [{ id: 7, name: 'شرکت الف' }] } },
        { provide: StateService, useValue: { appState: {} } },
        { provide: ActivatedRoute, useValue: { snapshot: { paramMap: new Map([['scope', 'finance'], ['id', '9']]) as any } } },
      ],
    }).compileComponents();
    nav = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
  });

  afterEach(() => vi.restoreAllMocks());

  it('skips technical keys and non string/number values; shows server message and field error', async () => {
    await create();
    const keys = fixture.nativeElement.querySelectorAll('[data-testid="outbox-field"]');
    expect(keys.length).toBe(2); // title, amount
    expect(isTechnicalOutboxKey('attachment_upload_id')).toBe(true);
    expect(isTechnicalOutboxKey('sync_id')).toBe(true);
    expect(isTechnicalOutboxKey('title')).toBe(false);
    expect(fixture.nativeElement.querySelector('[data-testid="outbox-error-message"]').textContent).toContain('داده نامعتبر');
    expect(fixture.nativeElement.querySelector('[data-testid="outbox-field-error"]').textContent).toContain('مبلغ از سقف بیشتر است');
    expect(fixture.nativeElement.querySelector('[data-testid="outbox-error-conflict"]')).toBeNull();
  });

  it('send passes only the changed fields (numbers stay numbers) then goes back to the outbox', async () => {
    await create();
    const amount = fixture.nativeElement.querySelector('#outbox-f-amount') as HTMLInputElement;
    amount.value = '500';
    amount.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    (fixture.nativeElement.querySelector('[data-testid="outbox-error-send"]') as HTMLButtonElement).click();
    await fixture.whenStable();

    expect(sync.retryError).toHaveBeenCalledWith(9, 'finance', { amount: 500 });
    expect(nav).toHaveBeenCalledWith(['/app/outbox']);
  });

  it('an invalid number is not sent and shows a field error', async () => {
    await create();
    const comp = fixture.componentInstance;
    comp.values['amount'] = 'abc';
    (fixture.nativeElement.querySelector('[data-testid="outbox-error-send"]') as HTMLButtonElement).click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(sync.retryError).not.toHaveBeenCalled();
    expect(fixture.nativeElement.querySelector('[data-testid="outbox-field-error"]').textContent).toContain('عدد معتبر');
  });

  it('shows server values beside the fields for a 409 conflict', async () => {
    entry.statusCode = 409;
    entry.serverResponse = { server_record: { title: 'خرید سرور', amount: 900 } };
    await create();
    expect(fixture.nativeElement.querySelector('[data-testid="outbox-error-conflict"]')).toBeTruthy();
    const servers = Array.from(fixture.nativeElement.querySelectorAll('[data-testid="outbox-field-server"]')).map((e: any) => e.textContent);
    expect(servers.join(' ')).toContain('خرید سرور');
    expect(servers.join(' ')).toContain('900');
  });

  it('discard asks for confirmation before deleteError; back goes to the outbox', async () => {
    await create();
    (fixture.nativeElement.querySelector('[data-testid="outbox-error-discard"]') as HTMLButtonElement).click();
    await fixture.whenStable();
    expect(confirm.open).toHaveBeenCalled();
    expect(sync.deleteError).toHaveBeenCalledWith(9, 'finance');

    (fixture.nativeElement.querySelector('[data-testid="outbox-error-back"]') as HTMLButtonElement).click();
    expect(nav).toHaveBeenCalledWith(['/app/outbox']);
  });
});
