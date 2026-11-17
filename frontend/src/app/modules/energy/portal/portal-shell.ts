import { Component, computed, inject, signal } from '@angular/core';
import { Router, RouterLink, RouterOutlet } from '@angular/router';
import { ActionButtonComponent } from '../../../shared/components/action-button/action-button.component';
import { BRANDING } from '../../../core/branding';
import { faDigits } from '../../../core/utils/date-utils';
import { PortalApiService } from '../api/portal-api.service';
import { PortalSession } from './portal-session';

/** قاب صفحه‌های مشترک واردشده: سربرگ با لوگو و خروج، بی منوی سازمانی */
@Component({
  selector: 'portal-shell',
  imports: [RouterOutlet, RouterLink, ActionButtonComponent],
  templateUrl: './portal-shell.html',
})
export class PortalShell {
  private api = inject(PortalApiService);
  private session = inject(PortalSession);
  private router = inject(Router);

  readonly brand = BRANDING.shortName;
  readonly mobile = computed(() => (this.session.mobile() ? faDigits(this.session.mobile()) : ''));
  readonly leaving = signal(false);

  /** خروج: نشست در سرور باطل می‌شود؛ اگر سرور در دسترس نباشد هم نشست این مرورگر پاک می‌شود */
  logout(): void {
    if (this.leaving()) return;
    this.leaving.set(true);
    const done = () => {
      this.session.end();
      void this.router.navigate(['/login'], { replaceUrl: true });
    };
    this.api.logout().subscribe({ next: done, error: done });
  }
}
