import { ChangeDetectionStrategy, Component, ElementRef, computed, forwardRef, input, signal, viewChild } from '@angular/core';
import { ControlValueAccessor, NG_VALUE_ACCESSOR } from '@angular/forms';
import { numberToPersianWords } from '../../../core/utils/number-to-words';
import { normalizeDigits } from '../../../core/utils/date-utils';

/** ممیز: نقطهٔ لاتین یا ممیز فارسی/عربی (٫) */
const DECIMAL_MARKS = new Set(['.', '٫']);

/** تبدیل ارقام فارسی/عربی به لاتین و حذف هر چیز غیر رقم؛ با allowDot نخستین ممیز به «.» نگه داشته می‌شود */
function extractChars(text: string, allowDot = false): string {
  let out = '';
  let dot = false;
  for (const ch of normalizeDigits(text)) {
    if (ch >= '0' && ch <= '9') out += ch;
    else if (allowDot && !dot && DECIMAL_MARKS.has(ch)) {
      out += '.';
      dot = true;
    }
  }
  return out;
}

function normalize(digits: string): string {
  const t = digits.replace(/^0+/, '');
  return t === '' && digits !== '' ? '0' : t;
}

function group(digits: string): string {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** متن پاک (رقم و حداکثر یک «.») → مقدار نرمال: بی صفر ابتدایی، حداکثر fractionDigits رقم اعشار */
function toValue(chars: string, fractionDigits: number): string {
  const dot = fractionDigits > 0 ? chars.indexOf('.') : -1;
  if (dot < 0) return normalize(chars.replace(/\./g, ''));
  const int = normalize(chars.slice(0, dot)) || '0';
  return `${int}.${chars.slice(dot + 1).slice(0, fractionDigits)}`;
}

function format(value: string): string {
  const dot = value.indexOf('.');
  return dot < 0 ? group(value) : `${group(value.slice(0, dot))}.${value.slice(dot + 1)}`;
}

/**
 * ورودی مبلغ مشترک همهٔ صفحه‌ها: کیبورد عددی، جداکننده هزارگان، ارقام فارسی/عربی، معادل تومان.
 * - valueType: «string» (پیش‌فرض، رشتهٔ رقم) یا «number» (عدد؛ بیش از عدد امن پذیرفته نمی‌شود). خالی همیشه null.
 * - fractionDigits: شمار رقم اعشار مجاز (پیش‌فرض ۰ = ریال صحیح).
 * - compact / align: خانهٔ فشرده و وسط‌چین برای جدول‌ها.
 * رویدادهای keydown/focus/blur از input درونی تا خود تگ بالا می‌آیند و روی تگ گرفته می‌شوند.
 */
@Component({
  selector: 'app-amount-input',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'relative block min-w-0' },
  providers: [{ provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => AmountInputComponent), multi: true }],
  template: `
    <div class="min-w-0">
      <input
        #field
        type="text"
        [attr.inputmode]="fractionDigits() > 0 ? 'decimal' : 'numeric'"
        dir="ltr"
        autocomplete="off"
        autocorrect="off"
        spellcheck="false"
        [class]="fieldClass()"
        [attr.id]="inputId() || null"
        [attr.aria-label]="ariaLabel() || null"
        [attr.aria-describedby]="describedBy() || null"
        [attr.aria-invalid]="invalid() || null"
        [class.border-rose-400]="invalid()"
        [placeholder]="placeholder()"
        [disabled]="disabled()"
        [value]="display()"
        (input)="onInput($event)"
        (focus)="onFocus($event)"
        (blur)="onTouched()"
      />
      @if (showToman() && tomanText(); as t) {
        <p class="text-[11px] text-fg-muted mt-1 tabular-nums" [class]="tomanClass()" data-toman>{{ t }}</p>
      }
      @if (showWords() && wordsText(); as w) {
        <p class="text-[11px] text-indigo-700 font-medium mt-1 leading-relaxed" data-words>{{ w }}</p>
      }
    </div>
  `,
})
export class AmountInputComponent implements ControlValueAccessor {
  readonly placeholder = input('');
  readonly inputId = input('');
  readonly ariaLabel = input('');
  /** شناسهٔ پیام خطای کنار فیلد */
  readonly describedBy = input<string | null>(null);
  readonly invalid = input(false);
  readonly showWords = input(false);
  readonly wordsUnit = input<'rial' | 'toman'>('rial');
  readonly showToman = input(true);
  /**
   * کلاس اضافهٔ متن تومان. در ردیف‌های افقی «absolute top-full inset-x-0 whitespace-nowrap» بدهید
   * (با پیشوند breakpoint در صورت نیاز) تا متن جا نگیرد و باکس هم‌تراز بقیهٔ باکس‌ها بماند.
   */
  readonly tomanClass = input('');
  /** نوع مقدار خروجی برای مدل */
  readonly valueType = input<'string' | 'number'>('string');
  /** شمار رقم اعشار مجاز؛ ۰ یعنی فقط عدد صحیح */
  readonly fractionDigits = input(0);
  /** خانهٔ کوچک برای جدول‌ها */
  readonly compact = input(false);
  readonly align = input<'end' | 'center'>('end');
  readonly fieldClass = computed(
    () =>
      'w-full bg-surface border border-line text-fg tabular-nums placeholder:text-fg-subtle outline-none ' +
      'focus-visible:ring-2 focus-visible:ring-indigo-500 disabled:opacity-60 disabled:cursor-not-allowed ' +
      (this.compact() ? 'min-h-[32px] rounded-lg px-1.5 text-xs font-bold ' : 'min-h-[40px] rounded-xl px-3 text-sm ') +
      (this.align() === 'center' ? 'text-center' : 'text-end'),
  );

  readonly wordsText = computed(() => {
    if (!this.showWords()) return '';
    const d = this.intPart();
    if (!d) return '';
    return numberToPersianWords(d, {
      unit: this.wordsUnit(),
      showTomanEquivalent: this.wordsUnit() === 'rial',
    });
  });

  private readonly field = viewChild<ElementRef<HTMLInputElement>>('field');
  /** مقدار نرمال: رقم لاتین و حداکثر یک «.» */
  private readonly value = signal('');
  private readonly intPart = computed(() => this.value().split('.')[0]);
  readonly disabled = signal(false);
  readonly display = computed(() => format(this.value()));
  readonly tomanText = computed(() => {
    const d = this.intPart();
    if (!d) return '';
    // همان ارقام و جداکنندهٔ خود باکس، تا عدد بالا و پایین یکدست دیده شود
    const toman = d.length > 1 ? d.slice(0, -1) : '0';
    return `${group(toman)} تومان`;
  });

  private onChange: (v: string | number | null) => void = () => {};
  onTouched: () => void = () => {};

  onFocus(ev: FocusEvent): void {
    const el = ev.target as HTMLInputElement;
    try {
      el.select();
    } catch {}
    if (typeof window !== 'undefined') {
      setTimeout(() => {
        try {
          el.select();
        } catch {}
      }, 0);
    }
  }

  onInput(ev: Event): void {
    const el = ev.target as HTMLInputElement;
    const fd = this.fractionDigits();
    const raw = el.value;
    const caret = el.selectionStart ?? raw.length;
    const all = extractChars(raw, fd > 0);
    const next = toValue(all, fd);
    if (this.valueType() === 'number' && next !== '' && !Number.isSafeInteger(Number(next.split('.')[0]))) {
      // بیش از عدد امن جاوااسکریپت: مقدار قبلی می‌ماند تا عدد گرد و خراب نشود
      el.value = format(this.value());
      return;
    }
    this.value.set(next);
    const formatted = format(next);
    el.value = formatted;
    // جای نشانگر: به تعداد نویسه‌های معنادار (رقم و ممیز) سمت چپ نشانگر، پس از حذف صفرهای ابتدایی
    const leftChars = extractChars(raw.slice(0, caret), fd > 0).length;
    const intRaw = all.split('.')[0];
    const leadingStripped = intRaw.length - intRaw.replace(/^0+/, '').length;
    let target = Math.max(0, leftChars - Math.min(leadingStripped, leftChars));
    if (all.startsWith('.') && next.startsWith('0.')) target += 1; // «.۵» → «0.5»
    if (next === '0' && all.length > 0) target = Math.min(target, 1);
    let pos = 0;
    let seen = 0;
    while (pos < formatted.length && seen < target) {
      if (formatted[pos] !== ',') seen++;
      pos++;
    }
    try {
      el.setSelectionRange(pos, pos);
    } catch {
      /* برخی نوع‌های ورودی انتخاب را پشتیبانی نمی‌کنند */
    }
    this.onChange(this.emit(next));
  }

  private emit(v: string): string | number | null {
    const clean = v.endsWith('.') ? v.slice(0, -1) : v;
    if (clean === '') return null;
    return this.valueType() === 'number' ? Number(clean) : clean;
  }

  writeValue(v: number | string | null): void {
    const fd = this.fractionDigits();
    let d = '';
    if (v !== null && v !== undefined) {
      const s = String(v);
      d = fd > 0 ? toValue(extractChars(s, true), fd) : normalize(extractChars(s.split('.')[0]));
    }
    this.value.set(d);
    const el = this.field()?.nativeElement;
    if (el) el.value = format(d);
  }
  registerOnChange(fn: (v: string | number | null) => void): void {
    this.onChange = fn;
  }
  registerOnTouched(fn: () => void): void {
    this.onTouched = fn;
  }
  setDisabledState(isDisabled: boolean): void {
    this.disabled.set(isDisabled);
  }
}
