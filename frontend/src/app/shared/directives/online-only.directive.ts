import { DestroyRef, Directive, ElementRef, Renderer2, inject, input, signal } from '@angular/core';
import { NetworkStatusService } from '../../core/services/network-status.service';

/** عنوان کوتاه و دیدنی کنار دکمه‌های فقط‌آنلاین */
export const ONLINE_ONLY_SHORT_FA = 'فقط آنلاین';

/** توضیح کامل پیش‌فرض (title و aria-label) */
export const ONLINE_ONLY_REASON_FA = 'این کار فقط وقتی به سرور وصل هستید انجام می‌شود';

type SavedAttrs = { title: string | null; aria: string | null; ariaDisabled: string | null };

/**
 * کارهای پولی و سنگین (ت۱) فقط برخط‌اند: هنگام آفلاین بودن دکمه `aria-disabled` می‌شود و کلیک آن
 * متوقف می‌شود، عنوان کوتاه «فقط آنلاین» کنار متن دکمه دیده می‌شود (دکمهٔ فقط‌آیکون متن اضافه نمی‌گیرد)
 * و title و aria-label «نام کار؛ علت» می‌شوند. ویژگی `disabled` خود صفحه هرگز دست نمی‌خورد،
 * پس غیرفعال بودن به دلیل خود صفحه (قفل دوره، در حال انجام) با برگشت اتصال به هم نمی‌خورد.
 * ظاهر غیرفعال از قاعدهٔ سراسری `[data-online-only="off"]` در styles.css می‌آید.
 *
 * استفاده: `<button type="button" appOnlineOnly (click)="pay()">پرداخت</button>`
 * یا با علت اختصاصی: `appOnlineOnly="خروجی بانکی فقط برخط است"`.
 */
@Directive({
  selector: '[appOnlineOnly]',
  standalone: true,
  exportAs: 'onlineOnly',
  host: { '[attr.data-online-only]': 'offline() ? "off" : null' },
})
export class OnlineOnlyDirective {
  /** علت کامل اختصاصی (اختیاری) */
  readonly appOnlineOnly = input<string>('');

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly renderer = inject(Renderer2);
  private readonly _offline = signal(false);

  /** آیا اکنون آفلاین (یا سرور در دسترس نیست) هستیم؟ برای ترکیب در قالب‌ها */
  readonly offline = this._offline.asReadonly();

  private readonly network: NetworkStatusService;
  private label: HTMLElement | null = null;
  private saved: SavedAttrs | null = null;
  private applied: { title: string; aria: string } | null = null;

  constructor() {
    // سرویس singleton است؛ آزمون‌ها می‌توانند آن را با DI جایگزین کنند
    const network = inject(NetworkStatusService, { optional: true }) ?? NetworkStatusService.getInstance();
    this.network = network;
    const sub = network.state$.subscribe(() => this.apply(!network.isOnline));
    // محافظ کلیک (و Enter/Space که کلیک می‌سازند): در حالت آفلاین کار انجام نمی‌شود
    const guard = (event: Event) => {
      if (this._offline()) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    };
    this.host.addEventListener('click', guard, { capture: true });
    inject(DestroyRef).onDestroy(() => {
      sub.unsubscribe();
      this.host.removeEventListener('click', guard, { capture: true });
      this.apply(false);
    });
  }

  /** هر بررسی تغییر: وضعیت لحظه‌ای را هم با stream هم‌گام نگه می‌دارد */
  ngDoCheck(): void {
    this.apply(!this.network.isOnline);
  }

  /**
   * اتصال‌های میزبان (مثل title و aria-label دکمهٔ appAction) پس از ngDoCheck نوشته می‌شوند؛
   * اگر صفحه در حالت آفلاین مقدار تازه‌ای نوشت، همان مقدار نام اصلی می‌شود و علت دوباره گذاشته می‌شود.
   */
  ngAfterViewChecked(): void {
    if (!this._offline() || !this.saved || !this.applied) return;
    const el = this.host;
    const title = el.getAttribute('title');
    const aria = el.getAttribute('aria-label');
    if (title !== this.applied.title) this.saved.title = title;
    if (aria !== this.applied.aria) this.saved.aria = aria;
    if (el.getAttribute('aria-disabled') !== 'true') this.saved.ariaDisabled = el.getAttribute('aria-disabled');
    this.write();
  }

  private reason(): string {
    return this.appOnlineOnly() || ONLINE_ONLY_REASON_FA;
  }

  /** متن دیدنی دکمه بدون برچسب خود دایرکتیو */
  private visibleText(): string {
    const clone = this.host.cloneNode(true) as HTMLElement;
    clone.querySelectorAll('[data-online-only-label]').forEach((n) => n.remove());
    return (clone.textContent || '').replace(/\s+/g, ' ').trim();
  }

  /** «نام کار؛ علت» برای title و aria-label تا نام دکمه برای صفخوان گم نشود */
  private write(): void {
    if (!this.saved) return;
    const reason = this.reason();
    const name = this.saved.aria || this.visibleText() || '';
    const aria = name ? `${name}؛ ${reason}` : reason;
    const titleBase = this.saved.title && this.saved.title !== name ? this.saved.title : '';
    const title = titleBase ? `${titleBase}؛ ${reason}` : aria;
    this.applied = { title, aria };
    if (this.host.getAttribute('title') !== title) this.renderer.setAttribute(this.host, 'title', title);
    if (this.host.getAttribute('aria-label') !== aria) this.renderer.setAttribute(this.host, 'aria-label', aria);
    if (this.host.getAttribute('aria-disabled') !== 'true') this.renderer.setAttribute(this.host, 'aria-disabled', 'true');
  }

  private apply(offline: boolean): void {
    if (offline === this._offline() && (!offline || this.saved)) return;
    this._offline.set(offline);
    const el = this.host;
    if (offline) {
      this.saved = {
        title: el.getAttribute('title'),
        aria: el.getAttribute('aria-label'),
        ariaDisabled: el.getAttribute('aria-disabled'),
      };
      // برچسب کوتاه فقط وقتی دکمه متن دارد؛ دکمهٔ فقط‌آیکون (۴۰×۴۰) شلوغ نمی‌شود
      if (!this.label && this.visibleText()) {
        const span = this.renderer.createElement('span') as HTMLElement;
        span.className = 'ms-1.5 text-[10px] font-bold whitespace-nowrap hidden sm:inline';
        span.setAttribute('data-online-only-label', '');
        span.textContent = ONLINE_ONLY_SHORT_FA;
        this.renderer.appendChild(el, span);
        this.label = span;
      }
      this.write();
      return;
    }
    // برگشت اتصال
    if (this.saved) {
      this.restore('title', this.saved.title, this.applied?.title ?? null);
      this.restore('aria-label', this.saved.aria, this.applied?.aria ?? null);
      this.restore('aria-disabled', this.saved.ariaDisabled, 'true');
      this.saved = null;
    }
    if (this.label) {
      this.renderer.removeChild(el, this.label);
      this.label = null;
    }
    this.applied = null;
  }

  private restore(name: string, value: string | null, applied: string | null): void {
    const el = this.host;
    // اگر صفحه در این فاصله خودش مقدار تازه گذاشته، دست نمی‌زنیم
    if (el.getAttribute(name) !== applied) return;
    if (value === null) this.renderer.removeAttribute(el, name);
    else this.renderer.setAttribute(el, name, value);
  }
}
