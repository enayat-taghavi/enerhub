import { DOCUMENT } from '@angular/common';
import { Directive, ElementRef, OnDestroy, OnInit, inject } from '@angular/core';

/**
 * میزبان را به `body` می‌برد تا پنجرهٔ `position: fixed` درون نوار چسبان یا ظرف دارای
 * transform/backdrop-filter بریده نشود و وسط صفحه بنشیند (ورود اکسل و خروجی اکسل در command-center).
 * Angular همچنان خود کامپوننت را مدیریت می‌کند؛ با نابودی، گره از body برداشته می‌شود.
 */
@Directive({ selector: '[appBodyPortal]', standalone: true })
export class BodyPortalDirective implements OnInit, OnDestroy {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly doc = inject(DOCUMENT);

  ngOnInit(): void {
    const el = this.host.nativeElement;
    if (this.doc?.body && el.parentNode !== this.doc.body) this.doc.body.appendChild(el);
  }

  ngOnDestroy(): void {
    this.host.nativeElement.remove();
  }
}
