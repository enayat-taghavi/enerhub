// @vitest-environment jsdom
import '@angular/compiler';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { TestBed, getTestBed } from '@angular/core/testing';
import { BrowserTestingModule, platformBrowserTesting } from '@angular/platform-browser/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';

import {
  BankInquiryError,
  BankInquiryResult,
  BankInquiryService,
  BankInquiryStatus,
} from './bank-inquiry.service';
import { environment } from '../../../environments/environment';
import { SKIP_OFFLINE } from '../interceptors/offline.interceptor';
import { SKIP_GLOBAL_ERROR_TOAST } from '../error/error.interceptor';

try {
  getTestBed().initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
} catch {}

const BASE = `${environment.apiUrl}/integrations/jibit`;

describe('BankInquiryService', () => {
  let service: BankInquiryService;
  let httpMock: HttpTestingController;

  beforeEach(() => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    service = TestBed.inject(BankInquiryService);
    httpMock = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    httpMock.verify();
  });

  it('sends GET status with company_id query param and SKIP_OFFLINE context', async () => {
    const mockStatus: BankInquiryStatus = {
      enabled: true,
      fake_mode: false,
      can_use: true,
      can_refresh: true,
    };

    const promise = service.loadStatus(42);
    const req = httpMock.expectOne(r => r.url === `${BASE}/status/` && r.params.get('company_id') === '42');
    expect(req.request.method).toBe('GET');
    expect(req.request.context.get(SKIP_OFFLINE)).toBe(true);
    expect(req.request.context.get(SKIP_GLOBAL_ERROR_TOAST)).toBe(true);
    req.flush(mockStatus);

    expect(await promise).toEqual(mockStatus);
    expect(service.statusFor(42)).toEqual(mockStatus);
  });

  it('caches status per company and does not re-fetch unless forced', async () => {
    const st1: BankInquiryStatus = { enabled: true, fake_mode: false, can_use: true, can_refresh: false };
    const st2: BankInquiryStatus = { enabled: false, fake_mode: false, can_use: false, can_refresh: false };

    const p1 = service.loadStatus(1);
    httpMock.expectOne(`${BASE}/status/?company_id=1`).flush(st1);
    expect(await p1).toEqual(st1);

    // Cached hit: zero HTTP calls
    expect(await service.loadStatus(1)).toEqual(st1);
    httpMock.expectNone(`${BASE}/status/?company_id=1`);

    // Different company triggers a separate call
    const p2 = service.loadStatus(2);
    httpMock.expectOne(`${BASE}/status/?company_id=2`).flush(st2);
    expect(await p2).toEqual(st2);

    // Null companyId returns disabled status without HTTP
    expect(await service.loadStatus(null)).toEqual({
      enabled: false,
      fake_mode: false,
      can_use: false,
      can_refresh: false,
    });
  });

  it('returns all-false status on HTTP error without throwing', async () => {
    const promise = service.loadStatus(99);
    const req = httpMock.expectOne(`${BASE}/status/?company_id=99`);
    expect(req.request.context.get(SKIP_OFFLINE)).toBe(true);
    req.flush({ detail: 'خطای سرور' }, { status: 500, statusText: 'Server Error' });

    const status = await promise;
    expect(status).toEqual({
      enabled: false,
      fake_mode: false,
      can_use: false,
      can_refresh: false,
    });
  });

  it('sends POST lookup with snake_case body + SKIP_OFFLINE and maps error detail', async () => {
    const okResult: BankInquiryResult = {
      kind: 'iban',
      value: 'IR780170000000101111111001',
      from_cache: false,
      checked_at: '2026-11-26T10:00:00Z',
      source: 'jibit',
      fake: false,
      bank_code: '017',
      bank_name: 'بانک ملی ایران',
      card_type: '',
      owners: ['علی رضایی'],
      owner_name: 'علی رضایی',
      account_number: '101111111001',
      iban: 'IR780170000000101111111001',
      status: 'ACTIVE',
      status_fa: 'فعال',
      compare: 'match',
    };

    const pOk = service.lookup({
      kind: 'iban',
      value: 'IR780170000000101111111001',
      companyId: 5,
      origin: 'form',
      refresh: false,
      expectedName: ' علی رضایی ',
    });
    const reqOk = httpMock.expectOne(`${BASE}/lookup/`);
    expect(reqOk.request.method).toBe('POST');
    expect(reqOk.request.context.get(SKIP_OFFLINE)).toBe(true);
    expect(reqOk.request.body).toEqual({
      kind: 'iban',
      value: 'IR780170000000101111111001',
      company_id: 5,
      origin: 'form',
      refresh: false,
      expected_name: 'علی رضایی',
    });
    reqOk.flush(okResult);
    expect(await pOk).toEqual(okResult);

    const pErr = service.lookup({
      kind: 'card',
      value: '5859831247593543',
      companyId: 5,
    });
    const reqErr = httpMock.expectOne(`${BASE}/lookup/`);
    expect(reqErr.request.context.get(SKIP_OFFLINE)).toBe(true);
    reqErr.flush(
      { detail: 'سقف روزانه پر شده است', code: 'daily_cap', category: 'limit' },
      { status: 429, statusText: 'Too Many Requests' },
    );

    let caught: BankInquiryError | null = null;
    try {
      await pErr;
    } catch (e) {
      caught = e as BankInquiryError;
    }
    expect(caught).toEqual({
      status: 429,
      detail: 'سقف روزانه پر شده است',
      code: 'daily_cap',
      category: 'limit',
    });
  });

  it('sends matchNationalCode and acknowledge with snake_case keys and SKIP_OFFLINE', async () => {
    const pMatch = service.matchNationalCode({
      iban: 'IR780170000000101111111001',
      nationalCode: '0012345678',
      birthDate: '1370/01/01',
      companyId: 3,
    });
    const reqMatch = httpMock.expectOne(`${BASE}/match-national-code/`);
    expect(reqMatch.request.method).toBe('POST');
    expect(reqMatch.request.context.get(SKIP_OFFLINE)).toBe(true);
    expect(reqMatch.request.body).toEqual({
      iban: 'IR780170000000101111111001',
      national_code: '0012345678',
      birth_date: '1370/01/01',
      company_id: 3,
    });
    reqMatch.flush({ matched: true, from_cache: false, checked_at: '2026-11-26T10:00:00Z', fake: false });
    expect(await pMatch).toEqual({
      matched: true,
      from_cache: false,
      checked_at: '2026-11-26T10:00:00Z',
      fake: false,
    });

    const pAck = service.acknowledge({
      entityType: 'personnel_profile',
      entityId: 123,
      warnings: ['نام صاحب حساب «علی اکبری» با نام شخص نمیخواند'],
      companyId: 3,
    });
    const reqAck = httpMock.expectOne(`${BASE}/acknowledge/`);
    expect(reqAck.request.method).toBe('POST');
    expect(reqAck.request.context.get(SKIP_OFFLINE)).toBe(true);
    expect(reqAck.request.body).toEqual({
      entity_type: 'personnel_profile',
      entity_id: 123,
      warnings: ['نام صاحب حساب «علی اکبری» با نام شخص نمیخواند'],
      company_id: 3,
      note: '',
    });
    reqAck.flush({});
    await pAck;
  });
});
