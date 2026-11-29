import { Directive, EventEmitter, HostListener, Input, OnDestroy, Output } from '@angular/core';

/**
 * دکمه‌ای که فایل برمی‌دارد و فوراً کاری می‌کند (ورود از اکسل، بارگذاری اسکن)؛ ظاهر دکمه دست نمی‌خورد.
 * ورودی فایل پنهان را خودش می‌سازد و پس از هر انتخاب خالی می‌کند تا همان فایل دوباره انتخاب‌شدنی باشد.
 *
 *   <button appAction="import-excel" appFilePick=".xlsx,.xls" (filePicked)="importExcel($event)"></button>
 *   <button appAction="upload" appFilePick="image/*,.pdf" [filePickMultiple]="true" (filesPicked)="add($event)"></button>
 */
@Directive({
  selector: '[appFilePick]',
  standalone: true,
})
export class FilePickDirective implements OnDestroy {
  /** فهرست accept ورودی فایل */
  @Input('appFilePick') accept = '';
  @Input() filePickMultiple = false;
  @Output() filePicked = new EventEmitter<File>();
  @Output() filesPicked = new EventEmitter<File[]>();

  private input?: HTMLInputElement;

  @HostListener('click', ['$event'])
  open(event: Event): void {
    const host = event.currentTarget as HTMLButtonElement | null;
    if (host?.disabled || host?.getAttribute('aria-disabled') === 'true') return;
    const input = this.ensureInput();
    input.accept = this.accept;
    input.multiple = this.filePickMultiple;
    input.value = '';
    input.click();
  }

  ngOnDestroy(): void {
    this.input?.remove();
  }

  private ensureInput(): HTMLInputElement {
    if (this.input) return this.input;
    const input = document.createElement('input');
    input.type = 'file';
    input.hidden = true;
    input.setAttribute('aria-hidden', 'true');
    input.tabIndex = -1;
    input.addEventListener('change', () => {
      const files = Array.from(input.files ?? []);
      if (!files.length) return;
      if (this.filePickMultiple) this.filesPicked.emit(files);
      else this.filePicked.emit(files[0]);
    });
    document.body.appendChild(input);
    this.input = input;
    return input;
  }
}
