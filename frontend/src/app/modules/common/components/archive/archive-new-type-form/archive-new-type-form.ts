import { CommonModule } from '@angular/common';
import { ChangeDetectionStrategy, Component, EventEmitter, Input, Output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActionButtonComponent } from '../../../../../shared/components/action-button/action-button.component';
import { OnlineOnlyDirective } from '../../../../../shared/directives/online-only.directive';
import { archiveTypeKey } from '../../../../../core/models/company-archive.helpers';
import { ArchiveDocumentType, ArchiveTypeScope } from '../../../../../core/models/company-archive.model';
import { ARCHIVE_TYPE_SCOPE_LABELS } from '../../../../../core/models/company-archive.texts';
import { similarTypeChips } from '../archive-helpers';

const TYPE_SCOPES: readonly ArchiveTypeScope[] = ['company', 'project', 'all'];

/** پیام زردرنگ «این نوع از پیش هست» (در فرم ساخت نوع و کنار انتخاب نوع صفحهٔ افزودن مدرک). */
@Component({
  selector: 'app-archive-duplicate-notice',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (message) {
      <p
        role="status"
        class="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-bold text-amber-800"
        [attr.data-testid]="testId"
      >
        {{ message }}
      </p>
    }
  `,
})
export class ArchiveDuplicateNoticeComponent {
  @Input() message = '';
  @Input() testId = 'archive-type-duplicate';
}

/**
 * فرم مشترک ساخت نوع مدرک تازه (عنوان، دامنه، انقضا، هشدار نوع مشابه و تکراری، دکمهٔ ساختن).
 * صفحهٔ «افزودن مدرک» و صفحهٔ «نوع‌های مدرک» فقط وضعیت و رویدادها را می‌دهند.
 * شناسهٔ آزمون‌ها از `testIdPrefix` ساخته می‌شود: `-title`، `-scope-<دامنه>`، `-has-expiry`،
 * `-similar`، `-chip-<کلید>`، `-duplicate`، `-error`، `-create`.
 */
@Component({
  selector: 'app-archive-new-type-form',
  standalone: true,
  imports: [CommonModule, FormsModule, ActionButtonComponent, OnlineOnlyDirective, ArchiveDuplicateNoticeComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'flex flex-col gap-3 min-w-0' },
  template: `
    <div class="flex flex-col gap-1.5 min-w-0">
      <label [for]="testIdPrefix + '-title'" class="text-xs font-bold text-fg">عنوان نوع</label>
      <input
        [id]="testIdPrefix + '-title'"
        type="text"
        maxlength="120"
        [ngModel]="title"
        (ngModelChange)="title = $event; titleChange.emit($event); titleEdited.emit()"
        placeholder="عنوان نوع مدرک…"
        [attr.data-testid]="testIdPrefix + '-title'"
        class="w-full min-h-[40px] px-3 rounded-xl border border-line bg-surface-muted text-xs sm:text-sm font-bold text-fg placeholder:text-fg-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
      />
    </div>

    @if (chips.length > 0) {
      <div class="flex flex-col gap-1.5" [attr.data-testid]="testIdPrefix + '-similar'">
        <span class="text-[11px] font-bold text-fg-muted">نوع‌های مشابه موجود:</span>
        <div class="flex flex-wrap gap-1.5">
          @for (chip of chips; track keyOf(chip)) {
            <button
              type="button"
              (click)="chipClick.emit(chip)"
              [disabled]="disableInactiveChips && !chip.is_active"
              [title]="chipVerb + ' ' + chip.title"
              [attr.aria-label]="chipVerb + ' ' + chip.title"
              [attr.data-testid]="testIdPrefix + '-chip-' + keyOf(chip)"
              class="min-h-[40px] sm:min-h-[34px] px-3 py-1.5 rounded-xl border border-indigo-200 bg-surface text-indigo-700 hover:bg-indigo-100 text-xs font-bold cursor-pointer transition-colors disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
            >
              {{ chip.title }}
              @if (!chip.is_active) {
                <span class="text-fg-muted">(غیرفعال)</span>
              }
            </button>
          }
        </div>
      </div>
    }

    <div class="flex flex-col gap-1.5">
      <span class="text-xs font-bold text-fg">دامنهٔ کاربرد</span>
      <div role="group" aria-label="دامنهٔ کاربرد نوع" class="flex flex-wrap gap-2">
        @for (s of typeScopes; track s) {
          <button
            type="button"
            (click)="scope = s; scopeChange.emit(s)"
            [title]="scopeLabels[s]"
            [attr.aria-label]="scopeLabels[s]"
            [attr.aria-pressed]="scope === s"
            [attr.data-testid]="testIdPrefix + '-scope-' + s"
            class="min-h-[40px] px-3 py-1.5 rounded-xl border text-xs font-bold cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
            [ngClass]="scope === s ? 'border-indigo-600 bg-indigo-600 text-white' : 'border-line bg-surface text-fg hover:bg-surface-muted'"
          >
            {{ scopeLabels[s] }}
          </button>
        }
      </div>
    </div>

    <label class="inline-flex items-center gap-2 min-h-[40px] cursor-pointer text-xs font-bold text-fg select-none self-start">
      <input
        type="checkbox"
        [ngModel]="hasExpiry"
        (ngModelChange)="hasExpiry = $event; hasExpiryChange.emit($event)"
        [attr.data-testid]="testIdPrefix + '-has-expiry'"
        class="w-4 h-4 rounded border-line text-indigo-600 focus:ring-indigo-500"
      />
      <span>تاریخ انقضا دارد</span>
    </label>

    <app-archive-duplicate-notice [message]="duplicateMessage" [testId]="testIdPrefix + '-duplicate'" />

    @if (error) {
      <p
        role="alert"
        class="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-bold text-rose-700"
        [attr.data-testid]="testIdPrefix + '-error'"
      >
        {{ error }}
      </p>
    }

    <div class="flex items-center justify-end">
      <button
        type="button"
        appAction="create"
        appOnlineOnly
        display="label"
        size="md"
        [label]="creating ? 'در حال ساخت…' : 'ساختن'"
        [busy]="creating"
        [disabled]="creating"
        (click)="create.emit()"
        [attr.data-testid]="testIdPrefix + '-create'"
      ></button>
    </div>
  `,
})
export class ArchiveNewTypeFormComponent {
  /** پیشوند شناسهٔ آزمون‌ها و شناسهٔ فیلد عنوان */
  @Input() testIdPrefix = 'archive-new-type';
  /** نوع‌های موجود شرکت برای یافتن مشابه */
  @Input() existingTypes: ArchiveDocumentType[] = [];
  /** فعل برچسب چیپ مشابه («انتخاب» یا «مشاهده») */
  @Input() chipVerb = 'انتخاب';
  /** چیپ نوع غیرفعال کلیک‌ناپذیر باشد */
  @Input() disableInactiveChips = false;
  @Input() duplicateMessage = '';
  @Input() error = '';
  @Input() creating = false;

  @Input() title = '';
  @Output() titleChange = new EventEmitter<string>();
  @Input() scope: ArchiveTypeScope = 'all';
  @Output() scopeChange = new EventEmitter<ArchiveTypeScope>();
  @Input() hasExpiry = false;
  @Output() hasExpiryChange = new EventEmitter<boolean>();

  /** پس از هر تایپ در عنوان (برای پاک‌کردن پیام‌های قبلی صفحه) */
  @Output() titleEdited = new EventEmitter<void>();
  @Output() chipClick = new EventEmitter<ArchiveDocumentType>();
  @Output() create = new EventEmitter<void>();

  readonly typeScopes = TYPE_SCOPES;
  readonly scopeLabels = ARCHIVE_TYPE_SCOPE_LABELS;

  get chips(): ArchiveDocumentType[] {
    return similarTypeChips(this.existingTypes, this.title);
  }

  keyOf(type: ArchiveDocumentType): string {
    return archiveTypeKey(type);
  }
}
