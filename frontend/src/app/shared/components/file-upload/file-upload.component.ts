import {
  Component,
  Input,
  Output,
  EventEmitter,
  ElementRef,
  ViewChild,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { SvgIconDirective } from '../../icons/svg-icon.directive';
import { ActionButtonComponent } from '../action-button/action-button.component';

/** شکل انتخاب فایل: کادر بکش‌ورها‌کن، دکمهٔ کوچک «انتخاب فایل»، یا فقط آیکن پیوست */
export type FileUploadMode = 'zone' | 'button' | 'icon';

/**
 * تنها انتخاب‌گر فایل فرم‌ها (کادر، دکمه یا آیکن) با بررسی حجم و نوع فایل.
 *
 * استفاده:
 *   <app-file-upload accept=".xlsx,.xls,.csv" label="فایل اکسل پایه انبار" (fileSelected)="onFile($event)" />
 *   <app-file-upload mode="button" [camera]="true" accept="image/*,.pdf" label="رسید"
 *     [selectedFile]="file" (fileSelected)="file = $event" (fileRemoved)="file = null" />
 *   <app-file-upload mode="button" [multiple]="true" (filesSelected)="addDocs($event)" />
 *
 * برای دکمه‌ای که فقط فایل را برمی‌دارد و کاری می‌کند (ورود از اکسل) از `appFilePick` استفاده کنید.
 */
@Component({
  selector: 'app-file-upload',
  standalone: true,
  imports: [CommonModule, SvgIconDirective, ActionButtonComponent],
  host: { class: 'block min-w-0' },
  template: `
    @switch (effectiveMode) {
    @case ('icon') {
      <!-- حالت آیکن: یک دکمهٔ پیوست؛ پس از انتخاب، نام کوتاه فایل و دکمهٔ حذف -->
      <div class="flex items-center gap-1 min-w-0">
        @if (!displayName) {
          <button type="button" (click)="fileInput.click()" [disabled]="disabled"
            class="tap-target min-w-[40px] min-h-[40px] rounded-lg border border-dashed border-line text-fg-muted hover:text-indigo-700 hover:border-indigo-400 flex items-center justify-center cursor-pointer focus-visible:ring-2 focus-visible:ring-indigo-500 disabled:opacity-50 disabled:cursor-not-allowed"
            [title]="label" [attr.aria-label]="label">
            <svg appIcon="hero-paper-clip" class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"></svg>
          </button>
        } @else {
          <span class="flex items-center gap-1 min-w-0 max-w-[9rem] px-2 min-h-[40px] rounded-lg bg-emerald-50 text-emerald-800 text-[11px] font-bold"
            [title]="displayTitle">
            <svg appIcon="file" class="w-4 h-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"></svg>
            <span class="truncate">{{ displayName }}</span>
          </span>
          @if (canRemove) {
            <button appAction="close" size="sm" display="icon" tone="rose" label="حذف فایل" [disabled]="disabled" (click)="removeFile($event)"></button>
          }
        }
        <input #fileInput type="file" [accept]="accept" [multiple]="multiple" (change)="onFileChange($event)" class="hidden" />
      </div>
      @if (errorMessage) {
        <p class="mt-1 text-[10px] text-rose-600 font-bold" role="alert">{{ errorMessage }}</p>
      }
    }
    @case ('button') {
      <!-- حالت دکمه: «انتخاب فایل» (و روی موبایل «دوربین»)؛ پس از انتخاب، نام فایل و دکمهٔ حذف -->
      <div class="flex flex-wrap items-center gap-2 min-w-0">
        @if (camera) {
          <label class="relative md:hidden min-h-[40px] bg-surface border border-line rounded-xl text-xs font-bold text-fg cursor-pointer transition-colors inline-flex items-center shadow-sm has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-indigo-500"
            [ngClass]="[sizeClass, disabled ? 'opacity-50 cursor-not-allowed' : 'hover:bg-surface-muted']"
            title="عکس با دوربین">
            <input type="file" accept="image/*" capture="environment" class="sr-only" aria-label="عکس با دوربین" [disabled]="disabled" (change)="onCameraChange($event)" />
            <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" appIcon="camera" aria-hidden="true"></svg>
            <span [ngClass]="labelClass">دوربین</span>
          </label>
        }
        <label class="relative min-h-[40px] bg-surface border border-line rounded-xl text-xs font-bold text-fg cursor-pointer transition-colors inline-flex items-center shadow-sm has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-indigo-500"
          [ngClass]="[sizeClass, disabled ? 'opacity-50 cursor-not-allowed' : 'hover:bg-surface-muted']"
          [title]="buttonTitle">
          <input #fileInput [attr.id]="inputId || null" type="file" [accept]="accept" [multiple]="multiple" class="sr-only"
            [attr.aria-label]="ariaName" [disabled]="disabled" (change)="onFileChange($event)" />
          <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" [appIcon]="displayName ? 'file' : 'file-plus'"
            [class.text-emerald-600]="dense && !!displayName && !lost" [class.text-amber-600]="dense && lost" aria-hidden="true"></svg>
          <span [ngClass]="labelClass">{{ buttonLabel }}</span>
        </label>
        @if (displayName) {
          <span class="text-[11px] truncate max-w-[12rem]" [ngClass]="dense ? 'lg:sr-only' : ''" [class.text-fg-muted]="!lost" [class.text-amber-800]="lost" [title]="displayTitle">
            {{ displayName }}{{ lost ? ' (دوباره انتخاب کنید)' : '' }}
          </span>
          @if (canRemove) {
            <button type="button" appAction="close" display="icon" size="sm" label="حذف فایل" [disabled]="disabled" (click)="removeFile($event)"></button>
          }
        }
      </div>
      @if (errorMessage) {
        <p class="mt-1 text-[10px] text-rose-600 font-bold" role="alert">{{ errorMessage }}</p>
      }
    }
    @default {
    <div
      #dropZone
      class="drag-zone border-2 border-dashed rounded-2xl p-6 text-center transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
      [ngClass]="isDragging ? 'border-indigo-400 bg-indigo-50/50' : 'border-slate-200 bg-slate-50 hover:border-slate-300 hover:bg-slate-100/50'"
      role="button"
      [attr.tabindex]="disabled ? -1 : 0"
      [attr.aria-label]="label"
      [attr.aria-disabled]="disabled || null"
      (click)="disabled || fileInput.click()"
      (keydown.enter)="$event.preventDefault(); disabled || fileInput.click()"
      (keydown.space)="$event.preventDefault(); disabled || fileInput.click()"
      (dragover)="onDragOver($event)"
      (dragleave)="onDragLeave($event)"
      (drop)="onDrop($event)"
    >
      @if (!displayName) {
        <!-- Empty State -->
        <div class="text-slate-400">
          <svg class="mx-auto mb-3" width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" appIcon="action-upload"></svg>
          <p class="text-xs font-bold text-slate-600 mb-1">{{ label }}</p>
          <p class="text-[10px] text-slate-400">
            فایل را اینجا بکشید یا <span class="text-indigo-500 font-bold">کلیک</span> کنید
          </p>
          @if (accept) {
            <p class="text-[10px] text-slate-400 mt-1">فرمت مجاز: {{ accept }}</p>
          }
          @if (maxSizeMB) {
            <p class="text-[10px] text-slate-400">حداکثر حجم: {{ maxSizeMB }} مگابایت</p>
          }
        </div>
      } @else {
        <!-- File Selected -->
        <div class="flex items-center gap-3 justify-center">
          <div class="w-10 h-10 rounded-xl bg-emerald-500/10 flex items-center justify-center text-emerald-500 shrink-0">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" appIcon="file"></svg>
          </div>
          <div class="text-right min-w-0">
            <p class="text-xs font-bold text-slate-700 truncate">{{ displayName }}</p>
            @if (selectedFile) {
              <p class="text-[10px] text-slate-400">{{ formatSize(selectedFile.size) }}</p>
            }
          </div>
          @if (canRemove) {
            <button
              appAction="close"
              size="sm"
              display="icon"
              tone="rose"
              label="حذف فایل"
              [disabled]="disabled"
              (click)="removeFile($event)"
            ></button>
          }
        </div>
      }

      <input
        #fileInput
        type="file"
        [accept]="accept"
        [multiple]="multiple"
        [disabled]="disabled"
        (change)="onFileChange($event)"
        class="hidden"
      />
    </div>

    @if (errorMessage) {
      <p class="mt-2 text-[10px] text-rose-500 font-bold" role="alert">{{ errorMessage }}</p>
    }
    }
    }
  `,
})
export class FileUploadComponent {
  @Input() accept = '';
  @Input() label = 'فایل خود را انتخاب کنید';
  @Input() maxSizeMB = 10;
  /** شکل انتخاب‌گر (پیش‌فرض کادر) */
  @Input() mode: FileUploadMode = 'zone';
  /** همان mode="icon" (نام قدیمی): فقط دکمهٔ پیوست برای ردیف‌های فرم چندردیفی */
  @Input() compact = false;
  /** حالت دکمه: دکمهٔ «دوربین» هم روی موبایل نشان داده شود */
  @Input() camera = false;
  /** متن کوتاه دکمه در حالت دکمه */
  @Input() buttonLabel = 'انتخاب فایل';
  /** حالت دکمه: دکمه‌ها فقط آیکن و نام فایل روی کامپیوتر پنهان (نام در title) */
  @Input() dense = false;
  /** فقط روی موبایل (زیر sm) آیکونی ۴۰×۴۰؛ از sm به بالا آیکون و برچسب. با dense یکجا به کار نمی‌رود. */
  @Input() denseMobile = false;

  get sizeClass(): string {
    if (this.dense) return 'w-10 px-0 justify-center';
    if (this.denseMobile) return 'w-10 sm:w-auto px-0 sm:px-3 py-2 justify-center gap-1.5';
    return 'px-3 py-2 gap-1.5';
  }

  get labelClass(): string {
    if (this.dense) return 'sr-only';
    return this.denseMobile ? 'sr-only sm:not-sr-only' : '';
  }
  @Input() disabled = false;
  /** چند فایل با هم؛ نتیجه در filesSelected می‌آید و نامی نگه داشته نمی‌شود */
  @Input() multiple = false;
  /** نام فایلی که از پیش‌نویس مانده ولی خود فایل دیگر نیست */
  @Input() lost = false;
  /** نام فایل برای نمایش وقتی File در دست نیست (مثلاً فایل ذخیره‌شده) */
  @Input() fileName = '';
  /** نام بدون File (fileName) هم دکمهٔ حذف داشته باشد؛ برای فایل ذخیره‌شده‌ای که از اینجا پاک نمی‌شود false */
  @Input() removableName = true;
  /** id ورودی فایل برای label بیرونی */
  @Input() inputId = '';
  @Input() selectedFile: File | null = null;
  @Output() fileSelected = new EventEmitter<File>();
  @Output() filesSelected = new EventEmitter<File[]>();
  @Output() fileRemoved = new EventEmitter<void>();

  @ViewChild('fileInput') fileInputRef?: ElementRef<HTMLInputElement>;

  isDragging = false;
  errorMessage = '';

  get effectiveMode(): FileUploadMode {
    return this.compact ? 'icon' : this.mode;
  }

  get displayName(): string {
    return this.selectedFile?.name || this.fileName || '';
  }

  get displayTitle(): string {
    if (this.selectedFile) return `${this.selectedFile.name} (${this.formatSize(this.selectedFile.size)})`;
    return this.lost ? `${this.fileName} (دوباره انتخاب کنید)` : this.fileName;
  }

  get canRemove(): boolean {
    return !!this.selectedFile || (!!this.fileName && this.removableName);
  }

  /** نام دسترسی‌پذیر ورودی: متن دیدنی دکمه و سپس برچسب صفحه */
  get ariaName(): string {
    return this.label && this.label !== this.buttonLabel ? `${this.buttonLabel}: ${this.label}` : this.buttonLabel;
  }

  get buttonTitle(): string {
    return this.dense && this.displayName ? this.displayTitle : this.label;
  }

  onDragOver(event: DragEvent): void {
    event.preventDefault();
    event.stopPropagation();
    if (!this.disabled) this.isDragging = true;
  }

  onDragLeave(event: DragEvent): void {
    event.preventDefault();
    event.stopPropagation();
    this.isDragging = false;
  }

  onDrop(event: DragEvent): void {
    event.preventDefault();
    event.stopPropagation();
    this.isDragging = false;
    if (this.disabled) return;
    this.processFiles(Array.from(event.dataTransfer?.files ?? []), this.accept);
  }

  onFileChange(event: Event): void {
    const input = event.target as HTMLInputElement;
    this.processFiles(Array.from(input.files ?? []), this.accept);
    // خالی کردن ورودی تا انتخاب دوبارهٔ همان فایل (مثلاً پس از خطای بارگذاری) هم رویداد بدهد
    input.value = '';
  }

  onCameraChange(event: Event): void {
    const input = event.target as HTMLInputElement;
    this.processFiles(Array.from(input.files ?? []), 'image/*');
    input.value = '';
  }

  removeFile(event: Event): void {
    event.stopPropagation();
    this.selectedFile = null;
    this.errorMessage = '';
    if (this.fileInputRef) {
      this.fileInputRef.nativeElement.value = '';
    }
    this.fileRemoved.emit();
  }

  formatSize(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1048576) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / 1048576).toFixed(1)} MB`;
  }

  private processFiles(files: File[], accept: string): void {
    this.errorMessage = '';
    if (!files.length) return;
    const picked = this.multiple ? files : files.slice(0, 1);
    const valid: File[] = [];
    for (const file of picked) {
      const error = this.validate(file, accept);
      if (error) {
        this.errorMessage = error;
      } else {
        valid.push(file);
      }
    }
    if (!valid.length) return;
    if (this.multiple) {
      this.filesSelected.emit(valid);
      return;
    }
    this.selectedFile = valid[0];
    this.fileSelected.emit(valid[0]);
  }

  /** خطای حجم یا نوع فایل؛ نوع با پسوند (.pdf)، نوع کامل (application/pdf) یا گروه (image/*) */
  private validate(file: File, accept: string): string {
    if (this.maxSizeMB && file.size > this.maxSizeMB * 1048576) {
      return `حجم فایل (${this.formatSize(file.size)}) از حداکثر مجاز (${this.maxSizeMB} مگابایت) بیشتر است.`;
    }
    if (accept && !fileMatchesAccept(file, accept)) {
      return `فرمت فایل مجاز نیست. فرمت‌های مجاز: ${accept}`;
    }
    return '';
  }
}

/** آیا فایل با فهرست accept (پسوند، نوع کامل یا گروه مثل image/*) جور است؟ */
export function fileMatchesAccept(file: { name: string; type?: string }, accept: string): boolean {
  const tokens = accept.split(',').map(t => t.trim().toLowerCase()).filter(Boolean);
  if (!tokens.length) return true;
  const ext = '.' + (file.name.split('.').pop() || '').toLowerCase();
  const type = (file.type || '').toLowerCase();
  return tokens.some(t => {
    if (t.startsWith('.')) return t === ext;
    // بعضی مرورگرها برای برخی فایل‌ها (مثل HEIC) نوعی نمی‌دهند؛ آن‌جا فقط پسوندها سخت‌گیرند
    if (!type) return true;
    if (t.endsWith('/*')) return type.startsWith(t.slice(0, -1));
    return t === type;
  });
}
