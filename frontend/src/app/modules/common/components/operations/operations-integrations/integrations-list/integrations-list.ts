import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { Router, RouterLink } from '@angular/router';
import { NavigationHistoryService } from '../../../../../../core/services/navigation-history.service';
import { ActionButtonComponent } from '../../../../../../shared/components/action-button/action-button.component';
import { CommandCenterComponent } from '../../../../../../shared/components/command-center/command-center.component';
import { LoadingSkeletonComponent } from '../../../../../../shared/components/loading-skeleton/loading-skeleton.component';
import { SvgIconDirective } from '../../../../../../shared/icons/svg-icon.directive';
import { FaNumberPipe } from '../../../../../../shared/pipes/fa-number.pipe';
import { PersianDatePipe } from '../../../../../../shared/pipes/persian-date.pipe';
import {
  IntegrationProviderSummary,
  IntegrationsAdminError,
  IntegrationsAdminService,
} from '../integrations-admin.service';

@Component({
  selector: 'app-integrations-list',
  standalone: true,
  imports: [
    CommonModule,
    RouterLink,
    ActionButtonComponent,
    CommandCenterComponent,
    LoadingSkeletonComponent,
    SvgIconDirective,
    FaNumberPipe,
    PersianDatePipe,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './integrations-list.html',
})
export class IntegrationsListComponent implements OnInit {
  private readonly admin = inject(IntegrationsAdminService);
  private readonly router = inject(Router);
  private readonly navHistory = inject(NavigationHistoryService, { optional: true });

  readonly providers = signal<IntegrationProviderSummary[]>([]);
  readonly isLoading = signal<boolean>(true);
  readonly errorMessage = signal<string | null>(null);

  ngOnInit(): void {
    void this.load();
  }

  async load(): Promise<void> {
    this.isLoading.set(true);
    this.errorMessage.set(null);
    try {
      const res = await this.admin.getProviders();
      this.providers.set(res?.results ?? []);
    } catch (err) {
      this.errorMessage.set((err as IntegrationsAdminError)?.detail || 'درخواست انجام نشد؛ دوباره تلاش کنید');
    } finally {
      this.isLoading.set(false);
    }
  }

  goBack(): void {
    if (this.navHistory?.canGoBack?.()) {
      this.navHistory.back();
      return;
    }
    void this.router.navigate(['/app/operations/cockpit']);
  }
}
