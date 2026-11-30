import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';

import { CompanyArchiveApiService } from './company-archive-api.service';
import { ApiService } from './api.service';
import {
  ArchiveDocument,
  ArchiveDocumentType,
  ArchivePage,
} from '../models/company-archive.model';

function makeDoc(overrides: Partial<ArchiveDocument> = {}): ArchiveDocument {
  return {
    id: 1,
    company: 10,
    company_name: 'شرکت الف',
    project: null,
    project_name: null,
    section: null,
    section_name: null,
    level: 'company',
    document_type: 'statute',
    custom_type: null,
    document_type_display: 'اساسنامه',
    doc_number: '100',
    title: 'اساسنامه شرکت',
    file: '/media/archive/statute.pdf',
    file_url: 'https://example.com/media/archive/statute.pdf',
    file_size: 2048,
    issue_date: '1403/01/01',
    expiry_date: null,
    expiry_status: 'permanent',
    days_until_expiry: null,
    is_confidential: false,
    version: 1,
    is_superseded: false,
    previous_version: null,
    description: null,
    uploaded_by: 3,
    uploaded_by_name: 'مدیر سیستم',
    deleted_at: null,
    deleted_by_name: null,
    created_at: '2026-01-01T10:00:00Z',
    updated_at: '2026-01-01T10:00:00Z',
    ...overrides,
  };
}

describe('CompanyArchiveApiService', () => {
  let service: CompanyArchiveApiService;
  let httpMock: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        ApiService,
        CompanyArchiveApiService,
      ],
    });

    service = TestBed.inject(CompanyArchiveApiService);
    httpMock = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    httpMock.verify();
  });

  it('list sends company_id, level, project_id and drops null, undefined, and empty string params', () => {
    service
      .list({
        company_id: 10,
        level: 'project',
        project_id: 25,
        section_id: null,
        document_type: undefined,
        search: '',
        expiry: '',
      })
      .subscribe();

    const req = httpMock.expectOne((r) => r.url.endsWith('/archive/documents/'));
    expect(req.request.method).toBe('GET');
    expect(req.request.params.get('company_id')).toBe('10');
    expect(req.request.params.get('level')).toBe('project');
    expect(req.request.params.get('project_id')).toBe('25');
    expect(req.request.params.has('section_id')).toBe(false);
    expect(req.request.params.has('document_type')).toBe(false);
    expect(req.request.params.has('search')).toBe(false);
    expect(req.request.params.has('expiry')).toBe(false);

    req.flush({ count: 0, next: null, previous: null, results: [] });
  });

  it('list sends include_superseded=1 and deleted=1 only when true', () => {
    service
      .list({
        company_id: 10,
        include_superseded: false,
        deleted: false,
      })
      .subscribe();

    const firstReq = httpMock.expectOne((r) => r.url.endsWith('/archive/documents/'));
    expect(firstReq.request.params.has('include_superseded')).toBe(false);
    expect(firstReq.request.params.has('deleted')).toBe(false);
    firstReq.flush({ count: 0, next: null, previous: null, results: [] });

    service
      .list({
        company_id: 10,
        include_superseded: true,
        deleted: true,
      })
      .subscribe();

    const secondReq = httpMock.expectOne((r) => r.url.endsWith('/archive/documents/'));
    expect(secondReq.request.params.get('include_superseded')).toBe('1');
    expect(secondReq.request.params.get('deleted')).toBe('1');
    secondReq.flush({ count: 0, next: null, previous: null, results: [] });

    service.list({ company_id: 10, include_superseded: 'only' }).subscribe();
    const thirdReq = httpMock.expectOne((r) => r.url.endsWith('/archive/documents/'));
    expect(thirdReq.request.params.get('include_superseded')).toBe('only');
    thirdReq.flush({ count: 0, next: null, previous: null, results: [] });
  });

  it('list maps a plain array response to an ArchivePage', () => {
    const docs = [makeDoc({ id: 1 }), makeDoc({ id: 2 })];
    let result: ArchivePage | undefined;

    service.list({ company_id: 10 }).subscribe((page) => {
      result = page;
    });

    const req = httpMock.expectOne((r) => r.url.endsWith('/archive/documents/'));
    req.flush(docs);

    expect(result).toEqual({
      count: 2,
      next: null,
      previous: null,
      results: docs,
    });
  });

  it('list passes a paginated ArchivePage response through unchanged', () => {
    const page: ArchivePage = {
      count: 42,
      next: 'https://example.com/api/archive/documents/?page=2',
      previous: null,
      results: [makeDoc()],
    };
    let result: ArchivePage | undefined;

    service.list({ company_id: 10, page: 1, page_size: 20 }).subscribe((res) => {
      result = res;
    });

    const req = httpMock.expectOne((r) => r.url.endsWith('/archive/documents/'));
    expect(req.request.params.get('page')).toBe('1');
    expect(req.request.params.get('page_size')).toBe('20');
    req.flush(page);

    expect(result).toEqual(page);
  });

  it('get requests a single document by id', () => {
    const doc = makeDoc({ id: 15 });
    let result: ArchiveDocument | undefined;

    service.get(15).subscribe((res) => {
      result = res;
    });

    const req = httpMock.expectOne((r) => r.url.endsWith('/archive/documents/15/'));
    expect(req.request.method).toBe('GET');
    req.flush(doc);

    expect(result).toEqual(doc);
  });

  it('create posts FormData with file, strings, numbers as strings, boolean as string, and skips null/undefined fields', () => {
    const file = new File(['pdf-bytes'], 'statute.pdf', { type: 'application/pdf' });

    service
      .create({
        company: 10,
        document_type: 'statute',
        title: 'اساسنامه',
        file,
        project: null,
        section: undefined,
        is_confidential: false,
        doc_number: 'A-12',
      })
      .subscribe();

    const req = httpMock.expectOne((r) => r.url.endsWith('/archive/documents/'));
    expect(req.request.method).toBe('POST');
    expect(req.request.body instanceof FormData).toBe(true);

    const body = req.request.body as FormData;
    expect(body.get('company')).toBe('10');
    expect(body.get('document_type')).toBe('statute');
    expect(body.get('title')).toBe('اساسنامه');
    expect(body.get('is_confidential')).toBe('false');
    expect(body.get('doc_number')).toBe('A-12');
    expect(body.has('project')).toBe(false);
    expect(body.has('section')).toBe(false);

    const uploadedFile = body.get('file') as File;
    expect(uploadedFile).toBeInstanceOf(File);
    expect(uploadedFile.name).toBe('statute.pdf');

    req.flush(makeDoc());
  });

  it('update with a file sends FormData via PATCH', () => {
    const file = new File(['updated'], 'updated.pdf', { type: 'application/pdf' });

    service
      .update(8, {
        title: 'عنوان جدید',
        file,
        is_confidential: true,
        expiry_date: null,
      })
      .subscribe();

    const req = httpMock.expectOne((r) => r.url.endsWith('/archive/documents/8/'));
    expect(req.request.method).toBe('PATCH');
    expect(req.request.body instanceof FormData).toBe(true);

    const body = req.request.body as FormData;
    expect(body.get('title')).toBe('عنوان جدید');
    expect(body.get('is_confidential')).toBe('true');
    expect(body.has('expiry_date')).toBe(false);

    const uploadedFile = body.get('file') as File;
    expect(uploadedFile).toBeInstanceOf(File);
    expect(uploadedFile.name).toBe('updated.pdf');

    req.flush(makeDoc({ id: 8, title: 'عنوان جدید' }));
  });

  it('update without a file sends a plain JSON object with defined fields via PATCH', () => {
    service
      .update(8, {
        title: 'ویرایش بدون فایل',
        expiry_date: null,
        doc_number: undefined,
        is_confidential: false,
      })
      .subscribe();

    const req = httpMock.expectOne((r) => r.url.endsWith('/archive/documents/8/'));
    expect(req.request.method).toBe('PATCH');
    expect(req.request.body instanceof FormData).toBe(false);
    expect(req.request.body).toEqual({
      title: 'ویرایش بدون فایل',
      expiry_date: null,
      is_confidential: false,
    });

    req.flush(makeDoc({ id: 8 }));
  });

  it('remove sends DELETE to the document endpoint', () => {
    service.remove(9).subscribe();

    const req = httpMock.expectOne((r) => r.url.endsWith('/archive/documents/9/'));
    expect(req.request.method).toBe('DELETE');
    req.flush(null);
  });

  it('restore sends POST with empty body to the restore endpoint', () => {
    service.restore(9).subscribe();

    const req = httpMock.expectOne((r) => r.url.endsWith('/archive/documents/9/restore/'));
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({});
    req.flush(makeDoc({ id: 9 }));
  });

  it('newVersion posts FormData to the new-version endpoint', () => {
    const file = new File(['v2'], 'v2.pdf', { type: 'application/pdf' });

    service
      .newVersion(9, {
        file,
        issue_date: '1404/01/15',
        expiry_date: null,
        description: 'نسخه دوم',
      })
      .subscribe();

    const req = httpMock.expectOne((r) =>
      r.url.endsWith('/archive/documents/9/new-version/'),
    );
    expect(req.request.method).toBe('POST');
    expect(req.request.body instanceof FormData).toBe(true);

    const body = req.request.body as FormData;
    expect(body.get('issue_date')).toBe('1404/01/15');
    expect(body.get('description')).toBe('نسخه دوم');
    expect(body.has('expiry_date')).toBe(false);

    const uploadedFile = body.get('file') as File;
    expect(uploadedFile).toBeInstanceOf(File);
    expect(uploadedFile.name).toBe('v2.pdf');

    req.flush(makeDoc({ id: 12, version: 2, previous_version: 9 }));
  });

  it('versions sends GET to the versions endpoint', () => {
    const history = [makeDoc({ id: 12, version: 2 }), makeDoc({ id: 9, version: 1 })];
    let result: ArchiveDocument[] | undefined;

    service.versions(12).subscribe((res) => {
      result = res;
    });

    const req = httpMock.expectOne((r) => r.url.endsWith('/archive/documents/12/versions/'));
    expect(req.request.method).toBe('GET');
    req.flush(history);

    expect(result).toEqual(history);
  });

  it('getProjects and getSections request /archive/documents/projects and /sections', () => {
    service.getProjects({ is_active: true }, 10).subscribe();
    const pReq = httpMock.expectOne((r) => r.url.endsWith('/archive/documents/projects/'));
    expect(pReq.request.method).toBe('GET');
    expect(pReq.request.params.get('company_id')).toBe('10');
    expect(pReq.request.params.get('is_active')).toBe('1');
    pReq.flush([]);

    service.getSections({ project_id: 25, is_active: true }, 10).subscribe();
    const sReq = httpMock.expectOne((r) => r.url.endsWith('/archive/documents/sections/'));
    expect(sReq.request.method).toBe('GET');
    expect(sReq.request.params.get('company_id')).toBe('10');
    expect(sReq.request.params.get('project_id')).toBe('25');
    expect(sReq.request.params.get('is_active')).toBe('1');
    sReq.flush([]);
  });

  it('listTypes sends GET with company_id param', () => {
    const types: ArchiveDocumentType[] = [
      {
        id: null,
        code: 'statute',
        title: 'اساسنامه',
        levels: ['company'],
        has_expiry: false,
        is_builtin: true,
        is_active: true,
      },
    ];
    let result: ArchiveDocumentType[] | undefined;

    service.listTypes(10).subscribe((res) => {
      result = res;
    });

    const req = httpMock.expectOne((r) => r.url.endsWith('/archive/document-types/'));
    expect(req.request.method).toBe('GET');
    expect(req.request.params.get('company_id')).toBe('10');
    req.flush(types);

    expect(result).toEqual(types);
  });

  it('createType sends POST with the four JSON fields', () => {
    service
      .createType({
        company: 10,
        title: 'قرارداد بیمه',
        level_scope: 'all',
        has_expiry: true,
      })
      .subscribe();

    const req = httpMock.expectOne((r) => r.url.endsWith('/archive/document-types/'));
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({
      company: 10,
      title: 'قرارداد بیمه',
      level_scope: 'all',
      has_expiry: true,
    });

    req.flush({
      id: 4,
      code: 'custom',
      title: 'قرارداد بیمه',
      levels: ['company', 'project', 'section'],
      has_expiry: true,
      is_builtin: false,
      is_active: true,
    });
  });

  it('updateType sends PATCH with defined fields only', () => {
    service
      .updateType(4, {
        title: 'بیمه تکمیلی',
        is_active: false,
        has_expiry: undefined,
      })
      .subscribe();

    const req = httpMock.expectOne((r) => r.url.endsWith('/archive/document-types/4/'));
    expect(req.request.method).toBe('PATCH');
    expect(req.request.body).toEqual({
      title: 'بیمه تکمیلی',
      is_active: false,
    });

    req.flush({
      id: 4,
      code: 'custom',
      title: 'بیمه تکمیلی',
      levels: ['company', 'project', 'section'],
      has_expiry: true,
      is_builtin: false,
      is_active: false,
    });
  });
});
