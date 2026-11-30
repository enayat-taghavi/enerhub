import { Injectable, inject } from '@angular/core';
import { Observable, map } from 'rxjs';
import { ApiService } from './api.service';
import { OrgProject, OrgProjectSection } from '../models/company.model';
import {
  ArchiveDocument,
  ArchiveDocumentInput,
  ArchiveDocumentPatch,
  ArchiveDocumentType,
  ArchiveListParams,
  ArchiveNewVersionInput,
  ArchivePage,
  ArchiveTypeInput,
  ArchiveTypePatch,
} from '../models/company-archive.model';

@Injectable({ providedIn: 'root' })
export class CompanyArchiveApiService {
  private readonly api = inject(ApiService);
  private readonly documentsEndpoint = '/archive/documents';
  private readonly typesEndpoint = '/archive/document-types';

  list(params: ArchiveListParams): Observable<ArchivePage> {
    const { include_superseded, deleted, ...rest } = params;
    const query: Record<string, unknown> = { ...rest };
    if (include_superseded === true) {
      query['include_superseded'] = '1';
    } else if (include_superseded === 'only') {
      query['include_superseded'] = 'only';
    }
    if (deleted === true) {
      query['deleted'] = '1';
    }

    return this.api
      .get<ArchivePage | ArchiveDocument[]>(this.documentsEndpoint, query)
      .pipe(
        map((response) =>
          Array.isArray(response)
            ? {
                count: response.length,
                next: null,
                previous: null,
                results: response,
              }
            : response,
        ),
      );
  }

  get(id: number): Observable<ArchiveDocument> {
    return this.api.get<ArchiveDocument>(`${this.documentsEndpoint}/${id}`);
  }

  create(input: ArchiveDocumentInput): Observable<ArchiveDocument> {
    return this.api.upload<ArchiveDocument>(this.documentsEndpoint, this.buildFormData(input));
  }

  update(id: number, patch: ArchiveDocumentPatch): Observable<ArchiveDocument> {
    const endpoint = `${this.documentsEndpoint}/${id}`;
    if (patch.file) {
      return this.api.patch<ArchiveDocument>(endpoint, this.buildFormData(patch));
    }
    return this.api.patch<ArchiveDocument>(endpoint, this.pickDefined(patch));
  }

  remove(id: number): Observable<void> {
    return this.api.delete<void>(`${this.documentsEndpoint}/${id}`);
  }

  restore(id: number): Observable<ArchiveDocument> {
    return this.api.post<ArchiveDocument>(`${this.documentsEndpoint}/${id}/restore`, {});
  }

  newVersion(id: number, input: ArchiveNewVersionInput): Observable<ArchiveDocument> {
    return this.api.upload<ArchiveDocument>(
      `${this.documentsEndpoint}/${id}/new-version`,
      this.buildFormData(input),
    );
  }

  versions(id: number): Observable<ArchiveDocument[]> {
    return this.api.get<ArchiveDocument[]>(`${this.documentsEndpoint}/${id}/versions`);
  }

  /**
   * پروژه‌ها و بخش‌های شرکت برای خوانندهٔ بایگانی (`docs_archive`)، بی نیاز به عضویت یا بخش «پروژه‌ها»
   * (`/api/org/` به چنین خواننده‌ای ۴۰۳ می‌دهد). امضا مثل OrgStructureApiService.
   */
  getProjects(params: { is_active?: boolean }, companyId: number): Observable<OrgProject[]> {
    return this.api.get<OrgProject[]>(`${this.documentsEndpoint}/projects`, this.optionQuery(params, companyId));
  }

  getSections(params: { project_id?: number; is_active?: boolean }, companyId: number | null): Observable<OrgProjectSection[]> {
    return this.api.get<OrgProjectSection[]>(`${this.documentsEndpoint}/sections`, this.optionQuery(params, companyId));
  }

  private optionQuery(params: { project_id?: number; is_active?: boolean }, companyId: number | null): Record<string, unknown> {
    const query: Record<string, unknown> = { company_id: companyId };
    if (params.project_id) query['project_id'] = params.project_id;
    if (params.is_active) query['is_active'] = '1';
    return query;
  }

  listTypes(companyId: number): Observable<ArchiveDocumentType[]> {
    return this.api.get<ArchiveDocumentType[]>(this.typesEndpoint, { company_id: companyId });
  }

  createType(input: ArchiveTypeInput): Observable<ArchiveDocumentType> {
    return this.api.post<ArchiveDocumentType>(this.typesEndpoint, {
      company: input.company,
      title: input.title,
      level_scope: input.level_scope,
      has_expiry: input.has_expiry,
    });
  }

  updateType(id: number, patch: ArchiveTypePatch): Observable<ArchiveDocumentType> {
    return this.api.patch<ArchiveDocumentType>(
      `${this.typesEndpoint}/${id}`,
      this.pickDefined(patch),
    );
  }

  private buildFormData(payload: object): FormData {
    const formData = new FormData();
    for (const [key, value] of Object.entries(payload)) {
      if (value === undefined || value === null) {
        continue;
      }
      if (value instanceof File) {
        formData.append(key, value, value.name);
      } else if (typeof value === 'boolean') {
        formData.append(key, value ? 'true' : 'false');
      } else {
        formData.append(key, String(value));
      }
    }
    return formData;
  }

  private pickDefined(payload: object): Record<string, unknown> {
    const defined: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(payload)) {
      if (value !== undefined) {
        defined[key] = value;
      }
    }
    return defined;
  }
}
