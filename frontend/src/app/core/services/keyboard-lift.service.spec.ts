import { TestBed } from '@angular/core/testing';
import { KeyboardLiftService } from './keyboard-lift.service';

/** ظرف اسکرول با scrollTop واقعی (jsdom اسکرول ندارد). */
function makeScroller(maxScroll: number): HTMLElement {
  const el = document.createElement('div');
  el.style.overflowY = 'auto';
  let top = 0;
  Object.defineProperty(el, 'scrollTop', {
    get: () => top,
    set: (v: number) => { top = Math.max(0, Math.min(maxScroll, v)); },
  });
  Object.defineProperty(el, 'scrollHeight', { get: () => 1000 + maxScroll });
  Object.defineProperty(el, 'clientHeight', { get: () => 1000 });
  return el;
}

function rect(top: number, bottom: number): DOMRect {
  return { top, bottom, left: 0, right: 300, width: 300, height: bottom - top, x: 0, y: top, toJSON: () => ({}) } as DOMRect;
}

describe('KeyboardLiftService', () => {
  let scroller: HTMLElement;
  let field: HTMLInputElement;
  let list: HTMLElement;
  let touch: boolean;

  function setup(maxScroll: number, fieldRect: DOMRect, listRect: DOMRect): void {
    scroller = makeScroller(maxScroll);
    field = document.createElement('input');
    field.setAttribute('role', 'combobox');
    field.setAttribute('aria-controls', 'kl-list');
    field.setAttribute('aria-expanded', 'true');
    list = document.createElement('ul');
    list.id = 'kl-list';
    scroller.append(field, list);
    document.body.appendChild(scroller);
    // پس از اسکرول، جای فیلد و فهرست به‌اندازهٔ scrollTop بالا می‌رود
    field.getBoundingClientRect = () => rect(fieldRect.top - scroller.scrollTop, fieldRect.bottom - scroller.scrollTop);
    list.getBoundingClientRect = () => rect(listRect.top - scroller.scrollTop, listRect.bottom - scroller.scrollTop);
  }

  beforeEach(() => {
    vi.useFakeTimers();
    touch = true;
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: touch && q === '(pointer: coarse)' }));
    document.elementFromPoint = () => null;
    TestBed.configureTestingModule({});
    TestBed.inject(KeyboardLiftService).start();
  });

  afterEach(() => {
    scroller?.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('فهرستِ زیر صفحه‌کلید را با اسکرول ظرف بالا می‌آورد', () => {
    const bottom = window.innerHeight;
    setup(500, rect(bottom - 100, bottom - 56), rect(bottom - 56, bottom + 120));
    field.focus();
    vi.advanceTimersByTime(400);
    expect(scroller.scrollTop).toBe(128);
  });

  it('فیلد را بالاتر از لبهٔ بالای صفحه نمی‌برد', () => {
    const bottom = window.innerHeight;
    setup(5000, rect(100, 144), rect(144, bottom + 2000));
    field.focus();
    vi.advanceTimersByTime(400);
    expect(scroller.scrollTop).toBe(92);
  });

  it('فهرستِ رو به بالا و دستگاه غیرلمسی دست نمی‌خورد', () => {
    const bottom = window.innerHeight;
    setup(500, rect(bottom - 50, bottom - 6), rect(bottom - 250, bottom - 50));
    field.focus();
    vi.advanceTimersByTime(400);
    expect(scroller.scrollTop).toBe(0);

    field.blur();
    scroller.remove();
    touch = false;
    setup(500, rect(bottom - 100, bottom - 56), rect(bottom - 56, bottom + 120));
    field.focus();
    vi.advanceTimersByTime(400);
    expect(scroller.scrollTop).toBe(0);
  });

  it('لبهٔ پایین ظرف اسکرول (بالای نوار تب‌ها) را هم حساب می‌کند', () => {
    setup(500, rect(500, 544), rect(544, 700));
    scroller.getBoundingClientRect = () => rect(0, 600);
    field.focus();
    vi.advanceTimersByTime(400);
    expect(scroller.scrollTop).toBe(108);
  });

  it('کلاس keyboard-open فقط وقتی فیلد متنی فوکوس دارد و صفحه کوتاه شده', () => {
    const full = window.innerHeight;
    const html = document.documentElement;
    const input = document.createElement('input');
    document.body.appendChild(input);
    try {
      input.focus();
      vi.advanceTimersByTime(400);
      expect(html.classList.contains('keyboard-open')).toBe(false);

      Object.defineProperty(window, 'innerHeight', { value: full - 300, configurable: true });
      window.dispatchEvent(new Event('resize'));
      expect(html.classList.contains('keyboard-open')).toBe(true);

      input.blur();
      vi.advanceTimersByTime(200);
      expect(html.classList.contains('keyboard-open')).toBe(false);
    } finally {
      Object.defineProperty(window, 'innerHeight', { value: full, configurable: true });
      input.remove();
    }
  });

  it('بدون جای اسکرول، فاصلهٔ موقت پایین می‌گذارد و پس از ترک فیلد برمی‌دارد', () => {
    const bottom = window.innerHeight;
    setup(0, rect(bottom - 100, bottom - 56), rect(bottom - 56, bottom + 120));
    field.focus();
    vi.advanceTimersByTime(400);
    expect(scroller.style.paddingBottom).toBe('128px');

    field.blur();
    vi.advanceTimersByTime(500);
    expect(scroller.style.paddingBottom).toBe('');
  });
});
