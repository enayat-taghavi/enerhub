import { Component, signal, effect, inject, ApplicationRef } from '@angular/core';
import { Router, RouterOutlet } from '@angular/router';
import { ToastContainerComponent, ToastService } from './shared/components/toast/toast.component';
import { ConfirmDialogComponent } from './shared/components/confirm-dialog/confirm-dialog.component';
import { DomainMigrationBannerComponent } from './shared/components/domain-migration-banner/domain-migration-banner.component';
import { AppVersionLockComponent } from './shared/components/app-version-lock/app-version-lock.component';
import { UpdateBarComponent } from './shared/components/update-bar/update-bar.component';
import { WebPushBarComponent } from './shared/components/webpush-bar/webpush-bar.component';
import { ShareOfferBarComponent } from './shared/components/share-offer-bar/share-offer-bar.component';
import { WhatsNewComponent } from './shared/components/whats-new/whats-new.component';
import { DomainMigrationService } from './core/services/domain-migration.service';
import { AuthService } from './core/auth/auth.service';
import { WebSocketService } from './core/http/websocket.service';
import { ClientTelemetryService } from './core/services/client-telemetry.service';
import { PermissionService } from './core/services/permission.service';
import { WorkflowTasksService } from './core/services/workflow-tasks.service';
import { AppUpdateService } from './core/platform/app-update.service';
import { initNativeShell } from './core/platform/native-shell';
import { setFileOutputErrorNotifier, setFileOutputInfoNotifier } from './core/platform/file-output';
import { initResumeSync, requestPersistentStorage } from './core/platform/device-lifecycle';
import { OfflineSyncService } from './core/services/offline-sync.service';
import { remindStaleOutbox, showStaleOutboxReminder } from './core/services/offline/stale-outbox-reminder';
import { getStoredCurrentUserId } from './core/services/sync-pull.service';

@Component({
  selector: 'app-root',
  imports: [RouterOutlet, ToastContainerComponent, ConfirmDialogComponent, DomainMigrationBannerComponent, AppVersionLockComponent, UpdateBarComponent, WebPushBarComponent, ShareOfferBarComponent, WhatsNewComponent],
  templateUrl: './app.html',
  styleUrl: './app.css'
})
export class App {
  protected readonly title = signal('warehouse-app');
  private router = inject(Router);
  private auth = inject(AuthService);
  private ws = inject(WebSocketService);
  private telemetry = inject(ClientTelemetryService);
  private appUpdate = inject(AppUpdateService);
  private domainMigration = inject(DomainMigrationService);
  private appRef = inject(ApplicationRef);
  private toast = inject(ToastService);
  private permissions = inject(PermissionService);
  private workflowTasks = inject(WorkflowTasksService);

  constructor() {
    setFileOutputErrorNotifier((m) => this.toast.error(m));
    setFileOutputInfoNotifier((m) => this.toast.show('info', m));
    // پشتیبانی از لینک‌های دارای هش استعلام
    if (typeof window !== 'undefined' && window.location.hash) {
      const hash = window.location.hash;
      const match = hash.match(/#\/?verify-card(?:\/([^/?#]+))?/);
      if (match) {
        const code = match[1];
        const targetUrl = code ? `/verify-card/${code}` : '/verify-card';
        this.router.navigateByUrl(targetUrl);
      }
    }

    effect(() => {
      if (this.auth.isLoggedIn()) {
        this.ws.connect();
        this.auth.sendDailyHeartbeat();
        this.telemetry.sendHeartbeat();
        this.permissions.start();
        this.workflowTasks.start();
      } else {
        this.ws.disconnect();
      }
    });

    this.appUpdate.init();
    this.domainMigration.init();
    initNativeShell(this.appRef);
    void requestPersistentStorage();
    // Android resume: the queue (with its resumable uploads) runs at once, then a job waiting > 6 h is reminded once
    initResumeSync(async () => {
      try {
        await OfflineSyncService.getInstance().processQueue();
      } finally {
        await this.remindStaleOutbox();
      }
    });
    if (typeof window !== 'undefined') setTimeout(() => void this.remindStaleOutbox(), 15000);
  }

  private async remindStaleOutbox(): Promise<void> {
    if (!this.auth.isLoggedIn()) return;
    await remindStaleOutbox(
      (count) => void showStaleOutboxReminder(count, (m) => this.toast.warning(m)),
      { userId: getStoredCurrentUserId() },
    );
  }
}

