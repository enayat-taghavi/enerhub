import { ChangeDetectionStrategy, Component, OnInit, inject, input, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ActionButtonComponent } from '../../../../../../shared/components/action-button/action-button.component';
import { LoadingSkeletonComponent } from '../../../../../../shared/components/loading-skeleton/loading-skeleton.component';
import { SvgIconDirective } from '../../../../../../shared/icons/svg-icon.directive';
import { FaNumberPipe } from '../../../../../../shared/pipes/fa-number.pipe';
import {
  IntegrationsAdminError,
  IntegrationsAdminService,
  JibitUsageResponse,
  kindLabel,
} from '../integrations-admin.service';

@Component({
  selector: 'app-jibit-panel',
  standalone: true,
  imports: [CommonModule, ActionButtonComponent, LoadingSkeletonComponent, SvgIconDirective, FaNumberPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './jibit-panel.html',
})
export class JibitPanelComponent implements OnInit {
  private readonly admin = inject(IntegrationsAdminService);

  readonly providerCode = input<string>('jibit');

  readonly usage = signal<JibitUsageResponse | null>(null);
  readonly isLoading = signal<boolean>(true);
  readonly errorMessage = signal<string | null>(null);

  readonly getKindLabel = kindLabel;

  ngOnInit(): void {
    void this.load();
  }

  async load(): Promise<void> {
    this.isLoading.set(true);
    this.errorMessage.set(null);
    try {
      const res = await this.admin.getUsage(this.providerCode());
      this.usage.set(res);
    } catch (err) {
      this.errorMessage.set((err as IntegrationsAdminError)?.detail || 'درخواست انجام نشد؛ دوباره تلاش کنید');
    } finally {
      this.isLoading.set(false);
    }
  }
}
