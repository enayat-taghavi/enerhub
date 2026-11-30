import { Component, inject, signal } from '@angular/core';
import { RouterOutlet } from '@angular/router';
import { WebUpdateService } from '../../../core/platform/web-update.service';
import { WebUpdateBarComponent } from '../../../shared/components/web-update-bar/web-update-bar.component';

/** ریشه‌ی پرتال مشترکین */
@Component({
  selector: 'portal-root',
  imports: [RouterOutlet, WebUpdateBarComponent],
  template: `
    <router-outlet />
    <app-web-update-bar
      [downloading]="webUpdate.updateDownloading()"
      [progress]="webUpdate.updateProgress()"
      [ready]="webUpdate.updateReady()"
      [dismissed]="webUpdate.updateDismissed()"
      [applying]="applying()"
      (apply)="onApply()"
      (dismiss)="webUpdate.dismissUpdate()" />
  `,
})
export class PortalApp {
  readonly webUpdate = inject(WebUpdateService);
  readonly applying = signal(false);

  async onApply(): Promise<void> {
    if (this.applying()) return;
    this.applying.set(true);
    try {
      await this.webUpdate.applyUpdate();
    } finally {
      this.applying.set(false);
    }
  }
}
