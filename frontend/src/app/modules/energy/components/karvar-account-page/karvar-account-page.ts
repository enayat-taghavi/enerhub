import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { AuthService } from '../../../../core/auth/auth.service';
import { CommandCenterComponent } from '../../../../shared/components/command-center';
import { ActionButtonComponent } from '../../../../shared/components/action-button/action-button.component';
import { LoadingSkeletonComponent } from '../../../../shared/components/loading-skeleton/loading-skeleton.component';
import { StatusBadgeComponent } from '../../../../shared/components/status-badge/status-badge.component';
import { ToggleSwitchComponent } from '../../../../shared/components/toggle-switch/toggle-switch.component';
import { ConfirmDialogService } from '../../../../shared/components/confirm-dialog/confirm-dialog.component';
import { ToastService } from '../../../../shared/components/toast/toast.component';
import { SvgIconDirective } from '../../../../shared/icons/svg-icon.directive';
import { STATUS_ICONS } from '../../../../shared/icons/semantic-icons';
import { PersianDatePipe } from '../../../../shared/pipes/persian-date.pipe';
import { EnergyApiService, EnergyError, KarvarAccountState, readEnergyError } from '../../api/energy-api.service';
import { ENERGY_ICONS } from '../../energy-icons';
import { EnergyLeaveAware } from '../../energy-leave.guard';

/** «اتصال کاروران»: نام کاربری و رمز حساب شرکت (رمز فقط‌نوشتنی) و آزمون اتصال */
@Component({
  selector: 'app-energy-karvar-account-page',
  standalone: true,
  imports: [CommonModule, FormsModule, CommandCenterComponent, ActionButtonComponent, LoadingSkeletonComponent,
    StatusBadgeComponent, ToggleSwitchComponent, SvgIconDirective, PersianDatePipe, RouterLink],
  templateUrl: './karvar-account-page.html',
})
export class EnergyKarvarAccountPage implements OnInit, EnergyLeaveAware {
  private api = inject(EnergyApiService);
  private toast = inject(ToastService);
  private confirmDialog = inject(ConfirmDialogService);
  private auth = inject(AuthService);

  readonly icons = ENERGY_ICONS;
  readonly statusIcons = STATUS_ICONS;

  readonly account = signal<KarvarAccountState | null>(null);
  readonly loading = signal(false);
  readonly busy = signal<'save' | 'test' | null>(null);
  readonly loadError = signal<EnergyError | null>(null);
  readonly saveError = signal<string | null>(null);
  readonly fieldErrors = signal<Record<string, string>>({});

  username = '';
  password = '';
  isActive = true;

  readonly isSimulator = computed(() => this.account()?.backend === 'simulator');
  readonly isRealService = computed(() => this.account()?.backend === 'real');
  /** پیامک کد ورود (کاوه‌نگار) در «سامانه‌های خارجی» است که فقط مدیر کل می‌بیند (OperationsGuard) */
  readonly isPlatformAdmin = computed(() => {
    const user = this.auth.user();
    return !!user?.is_superuser || (this.auth.userPermissions() || []).includes('admin_all');
  });

  ngOnInit(): void {
    this.load();
  }

  /** تازه‌سازی تغییر ذخیره‌نشده را بی‌پرسش پاک نمی‌کند */
  async refresh(): Promise<void> {
    if (this.busy() || !(await this.confirmLeave())) return;
    this.load();
  }

  load(): void {
    this.loading.set(true);
    this.loadError.set(null);
    this.api.getAccount().subscribe({
      next: acc => { this.apply(acc); this.loading.set(false); },
      error: err => { this.loadError.set(readEnergyError(err, 'دریافت حساب کاروران انجام نشد.')); this.loading.set(false); },
    });
  }

  private apply(acc: KarvarAccountState): void {
    this.account.set(acc);
    this.username = acc.username || '';
    this.isActive = acc.is_active ?? true;
    this.password = '';
  }

  hasChanges(): boolean {
    const acc = this.account();
    if (!acc) return false;
    return this.password !== '' || this.username.trim() !== (acc.username || '') || this.isActive !== (acc.is_active ?? true);
  }

  save(): void {
    if (this.busy()) return;
    const acc = this.account();
    const username = this.username.trim();
    const fields: Record<string, string> = {};
    if (!username) fields['username'] = 'نام کاربری را وارد کنید.';
    if (!this.password && !acc?.has_password) fields['password'] = 'رمز حساب کاروران را وارد کنید.';
    this.fieldErrors.set(fields);
    this.saveError.set(null);
    if (Object.keys(fields).length) return;

    this.busy.set('save');
    const body: { username: string; password?: string; is_active: boolean } = { username, is_active: this.isActive };
    if (this.password) body.password = this.password;
    this.api.saveAccount(body).subscribe({
      next: saved => {
        this.apply(saved);
        this.busy.set(null);
        this.toast.success('حساب کاروران ذخیره شد.');
      },
      error: err => {
        const e = readEnergyError(err, 'ذخیره‌ی حساب انجام نشد.');
        this.fieldErrors.set(e.fields);
        this.saveError.set(e.message);
        this.busy.set(null);
      },
    });
  }

  test(): void {
    if (this.busy() || !this.account()?.configured) return;
    this.busy.set('test');
    this.saveError.set(null);
    this.api.testAccount().subscribe({
      next: acc => {
        this.account.set(acc);
        this.busy.set(null);
        if (acc.last_check_ok) this.toast.success('اتصال به کاروران برقرار است.');
        else this.toast.error('اتصال به کاروران برقرار نشد.');
      },
      error: err => {
        this.saveError.set(readEnergyError(err, 'آزمون اتصال انجام نشد.').message);
        this.busy.set(null);
      },
    });
  }

  async confirmLeave(): Promise<boolean> {
    if (!this.hasChanges()) return true;
    const result = await this.confirmDialog.open({
      title: 'تغییرات ذخیره نشده',
      message: 'تغییرات این صفحه ذخیره نشده است. صفحه را ترک می‌کنید؟',
      type: 'warning',
      confirmText: 'ترک صفحه',
      cancelText: 'ماندن',
    });
    return result === true;
  }
}
