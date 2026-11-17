import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, computed, forwardRef, inject, input, linkedSignal, output, signal } from '@angular/core';
import { AbstractControl, ControlValueAccessor, FormControl, NG_VALIDATORS, NG_VALUE_ACCESSOR, ReactiveFormsModule, ValidationErrors, Validator } from '@angular/forms';
import { NgPersianDatepickerModule } from 'ng-persian-datepicker';
import { normalizeDigits, toGregorianDay, toShamsiDay } from '../../../core/utils/date-utils';
import { SvgIconDirective } from '../../icons/svg-icon.directive';

/** متن کامل تاریخ: سه بخش با «/» یا «-»، یا ۸ رقم بی‌جداکننده */
const RE_FULL_DATE = /^\d{4}[/-]\d{1,2}[/-]\d{1,2}$|^\d{8}$/;
let seq = 0;

/**
 * ورودی تاریخ مشترک همهٔ صفحه‌ها (تقویم شمسی + تایپ دستی).
 * - valueType: «shamsi» (پیش‌فرض، `YYYY/MM/DD` با رقم لاتین) یا «gregorian» (`YYYY-MM-DD`). خالی یا نادرست همیشه null.
 * - تایپ ارقام فارسی/عربی، «-» و ۸ رقم (`14050401`) پذیرفته و نرمال می‌شود.
 * - popupAlign: «start» (پیش‌فرض، تقویم از سمت راست باز می‌شود) یا «end» (برای ستون چپ). اگر تقویم در آن سمت
 *   در پنجره جا نشود، هنگام باز شدن خودکار به سمت دیگر می‌رود تا بریده نشود.
 * - inline: تقویم زیر خانه و در جریان صفحه باز می‌شود (بدون شناور شدن).
 * - min / max: مرز انتخاب به هر قالب تاریخ.
 * - dateChange: همان مقدار مدل، برای صفحه‌هایی که هنگام انتخاب کار دیگری هم می‌کنند.
 * - متن ناقص یا نادرست: مدل null می‌گیرد، کنترل خطای `dateInvalid` دارد و پس از ترک خانه کادر قرمز و پیام کوتاه نشان داده می‌شود.
 */
@Component({
  selector: 'app-date-input',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ReactiveFormsModule, NgPersianDatepickerModule, SvgIconDirective],
  host: { class: 'block min-w-0' },
  providers: [
    { provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => DateInputComponent), multi: true },
    { provide: NG_VALIDATORS, useExisting: forwardRef(() => DateInputComponent), multi: true },
  ],
  template: `
    <ng-persian-datepicker
      [uiIsVisible]="open()"
      (uiIsVisibleChange)="setOpen($event)"
      [dateInitValue]="false"
      [uiHideAfterSelectDate]="true"
      [dateMin]="minTs()"
      [dateMax]="maxTs()"
      class="block relative w-full"
      [class.to-datepicker]="alignEnd()"
      [class.datepicker-inline]="inline()"
    >
      <div [class]="boxClass()" [class.border-rose-400]="invalid() || showBad()">
        <input
          type="text"
          inputmode="numeric"
          dir="ltr"
          autocomplete="off"
          autocorrect="off"
          spellcheck="false"
          [formControl]="text"
          [attr.id]="inputId() || null"
          [attr.aria-label]="ariaLabel() || null"
          [attr.aria-describedby]="describedByAll()"
          [attr.aria-invalid]="invalid() || showBad() || null"
          [placeholder]="placeholder()"
          [class]="fieldClass()"
          (blur)="onBlur()"
        />
        @if (clearable() && hasText() && !disabled()) {
          <button
            type="button"
            data-date-clear
            [title]="clearLabel()"
            [attr.aria-label]="clearLabel()"
            [class]="iconBtnClass()"
            (click)="clear(); $event.stopPropagation()"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" appIcon="x" aria-hidden="true"></svg>
          </button>
        }
        <button
          type="button"
          data-date-toggle
          [title]="toggleLabel()"
          [attr.aria-label]="toggleLabel()"
          [attr.aria-expanded]="open()"
          [disabled]="disabled()"
          [class]="iconBtnClass()"
          (click)="setOpen(!open())"
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" appIcon="calendar" aria-hidden="true"></svg>
        </button>
      </div>
    </ng-persian-datepicker>
    @if (showBad()) {
      <p [id]="badId" class="text-[11px] font-bold text-rose-700 mt-1" role="alert" data-date-bad>تاریخ نادرست است</p>
    }
  `,
})
export class DateInputComponent implements ControlValueAccessor, Validator {
  readonly valueType = input<'shamsi' | 'gregorian'>('shamsi');
  readonly placeholder = input('۱۴۰۵/۰۱/۰۱');
  readonly inputId = input('');
  readonly ariaLabel = input('');
  /** نام کوتاه فیلد فقط برای برچسب دکمه‌ها وقتی فیلد برچسب دیدنی (label for) دارد و ariaLabel ندارد */
  readonly label = input('');
  /** شناسهٔ پیام خطای کنار فیلد */
  readonly describedBy = input<string | null>(null);
  readonly invalid = input(false);
  /** خانهٔ کوچک برای جدول‌ها و ردیف‌های فشرده */
  readonly compact = input(false);
  readonly popupAlign = input<'start' | 'end'>('start');
  readonly inline = input(false);
  readonly clearable = input(false);
  readonly min = input<string | Date | null>(null);
  readonly max = input<string | Date | null>(null);
  readonly dateChange = output<string | null>();

  /** متن داخل خانه (شمسی)؛ همان کنترلی که ng-persian-datepicker می‌خواند و می‌نویسد */
  readonly text = new FormControl<string>('', { nonNullable: true });
  readonly open = signal(false);
  /** سمت باز شدن تقویم؛ پیش‌فرض از popupAlign و هنگام باز شدن بر پایهٔ جای خالی پنجره */
  readonly alignEnd = linkedSignal(() => this.popupAlign() === 'end');
  private readonly hostEl = inject(ElementRef<HTMLElement>);
  readonly disabled = signal(false);
  readonly hasText = signal(false);
  /** متن هست ولی تاریخ کامل و درستی نیست */
  readonly badText = signal(false);
  /** خطای متن پس از ترک خانه دیده می‌شود، نه هنگام تایپ */
  readonly showBad = signal(false);

  /** شناسهٔ پیام «تاریخ نادرست» برای aria-describedby */
  readonly badId = `date-input-bad-${++seq}`;
  readonly describedByAll = computed(
    () => [this.describedBy(), this.showBad() ? this.badId : ''].filter(Boolean).join(' ') || null,
  );
  /** نام فیلد در برچسب دکمه‌ها تا صفحه‌خوان چند تاریخ یک صفحه را از هم جدا کند */
  private readonly fieldName = computed(() => this.ariaLabel() || this.label());
  readonly toggleLabel = computed(() => (this.fieldName() ? `انتخاب از تقویم: ${this.fieldName()}` : 'انتخاب از تقویم'));
  readonly clearLabel = computed(() => (this.fieldName() ? `پاک کردن تاریخ: ${this.fieldName()}` : 'پاک کردن تاریخ'));

  readonly minTs = computed(() => this.timestamp(this.min()));
  readonly maxTs = computed(() => this.timestamp(this.max()));
  readonly boxClass = computed(
    () =>
      'flex items-center gap-1 w-full bg-surface border border-line text-fg transition-colors ' +
      'focus-within:ring-2 focus-within:ring-indigo-500 focus-within:border-indigo-500 ' +
      'has-[input:disabled]:opacity-60 has-[input:disabled]:cursor-not-allowed ' +
      (this.compact() ? 'min-h-[32px] rounded-lg ps-1.5 pe-0.5' : 'min-h-[40px] rounded-xl ps-3 pe-1'),
  );
  readonly fieldClass = computed(
    () =>
      'flex-1 min-w-0 w-full bg-transparent outline-none tabular-nums text-end placeholder:text-fg-subtle ' +
      'disabled:cursor-not-allowed ' +
      (this.compact() ? 'text-xs font-bold py-1' : 'text-sm py-1.5'),
  );
  readonly iconBtnClass = computed(
    () =>
      'shrink-0 flex items-center justify-center rounded-lg text-fg-muted hover:text-indigo-600 hover:bg-slate-100 ' +
      'cursor-pointer disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ' +
      'w-10 h-10 lg:w-8 lg:h-8',
  );

  /** آخرین مقداری که به مدل داده شده (برای جلوگیری از ارسال تکراری) */
  private last: string | null = null;
  private writing = false;
  private onChange: (v: string | null) => void = () => {};
  private onValidatorChange: () => void = () => {};
  onTouched: () => void = () => {};

  constructor() {
    const sub = this.text.valueChanges.subscribe((t) => this.onText(t));
    inject(DestroyRef).onDestroy(() => sub.unsubscribe());
  }

  private onText(raw: string): void {
    this.hasText.set(!!raw);
    if (this.writing) return;
    const clean = normalizeDigits(raw ?? '');
    if (clean !== (raw ?? '').trim() && clean !== raw) {
      // ارقام فارسی/عربی → لاتین تا تقویم هم آن را بفهمد
      this.text.setValue(clean);
      return;
    }
    const shamsi = clean && RE_FULL_DATE.test(clean) ? toShamsiDay(clean) : '';
    this.setBad(!!clean && !shamsi);
    this.emit(shamsi ? this.convert(shamsi) : null);
  }

  private setBad(bad: boolean): void {
    if (!bad) this.showBad.set(false);
    if (bad !== this.badText()) {
      this.badText.set(bad);
      this.onValidatorChange();
    }
  }

  private convert(shamsi: string): string | null {
    if (this.valueType() === 'gregorian') return toGregorianDay(shamsi) || null;
    return shamsi;
  }

  private emit(v: string | null): void {
    if (v === this.last) return;
    this.last = v;
    this.onChange(v);
    this.dateChange.emit(v);
  }

  private timestamp(v: string | Date | null): number | null {
    if (!v) return null;
    const g = toGregorianDay(v);
    if (!g) return null;
    const [y, m, d] = g.split('-').map(Number);
    return new Date(y, m - 1, d).getTime();
  }

  onBlur(): void {
    const raw = this.text.value;
    if (raw) {
      const clean = normalizeDigits(raw);
      const shamsi = RE_FULL_DATE.test(clean) ? toShamsiDay(clean) : '';
      if (shamsi && shamsi !== raw) this.text.setValue(shamsi);
    }
    this.showBad.set(this.badText());
    this.onTouched();
  }

  setOpen(v: boolean): void {
    if (v && !this.open()) this.placePopup();
    this.open.set(v);
  }

  /** تقویم ۲۸۰ پیکسلی: اگر در سمت ترجیحی تا لبهٔ پنجره جا نشود و در سمت دیگر جا شود، سمت عوض می‌شود */
  private placePopup(): void {
    if (typeof window === 'undefined') return;
    const r = this.hostEl.nativeElement.getBoundingClientRect();
    if (!r.width) return;
    const width = 290;
    const vw = window.innerWidth || document.documentElement.clientWidth;
    const fitsStart = r.right - width >= 0;
    const fitsEnd = r.left + width <= vw;
    const wantEnd = this.popupAlign() === 'end';
    this.alignEnd.set(wantEnd ? fitsEnd || !fitsStart : !fitsStart && fitsEnd);
  }

  clear(): void {
    this.text.setValue('');
    this.open.set(false);
  }

  writeValue(v: string | Date | null | undefined): void {
    const shamsi = toShamsiDay(v ?? null);
    this.last = shamsi ? this.convert(shamsi) : null;
    this.writing = true;
    try {
      this.text.setValue(shamsi);
    } finally {
      this.writing = false;
    }
    this.setBad(false);
  }
  validate(_: AbstractControl): ValidationErrors | null {
    return this.badText() ? { dateInvalid: true } : null;
  }
  registerOnValidatorChange(fn: () => void): void {
    this.onValidatorChange = fn;
  }
  registerOnChange(fn: (v: string | null) => void): void {
    this.onChange = fn;
  }
  registerOnTouched(fn: () => void): void {
    this.onTouched = fn;
  }
  setDisabledState(isDisabled: boolean): void {
    this.disabled.set(isDisabled);
    if (isDisabled) {
      this.text.disable({ emitEvent: false });
      this.open.set(false);
    } else {
      this.text.enable({ emitEvent: false });
    }
  }
}
