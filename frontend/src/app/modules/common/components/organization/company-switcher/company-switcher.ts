import { Component, Input, inject, HostListener, ElementRef, OnInit, OnDestroy, ChangeDetectorRef } from '@angular/core';
import { CommonModule } from '@angular/common';
import { Subscription } from 'rxjs';
import { ActiveCompanyService } from '../../../../../core/services/active-company.service';
import { AuthService } from '../../../../../core/auth/auth.service';
import { ToastService } from '../../../../../shared/components/toast/toast.component';
import { Company } from '../../../../../core/models/company.model';
import { SvgIconDirective } from '../../../../../shared/icons/svg-icon.directive';

@Component({
  selector: 'app-company-switcher',
  standalone: true,
  imports: [CommonModule, SvgIconDirective],
  templateUrl: './company-switcher.html',
  styleUrls: ['./company-switcher.css']
})
export class CompanySwitcherComponent implements OnInit, OnDestroy {
  public companyService = inject(ActiveCompanyService);
  private auth = inject(AuthService);
  private toast = inject(ToastService);
  private elementRef = inject(ElementRef);
  private cdr = inject(ChangeDetectorRef);
  private sub?: Subscription;

  isOpen = false;

  /** `chip`: دکمهٔ سربرگ با منوی کشویی؛ `brand`: نام شرکت پس از «اتوماسیون» در نوار برند موبایل */
  @Input() variant: 'chip' | 'brand' = 'chip';

  public get isMultiCompanyUser(): boolean {
    const companies = this.companyService.availableCompanies || [];
    const isSuper = Boolean(
      this.companyService.isSuperuser ||
      this.auth.user()?.is_superuser ||
      this.auth.userPermissions().includes('admin_all') ||
      this.auth.user()?.roles?.includes('superuser') ||
      this.auth.user()?.roles?.includes('admin')
    );
    return companies.length > 1 || isSuper;
  }

  /**
   * نام شرکت برای سربرگ: بدون پیشوند «شرکت» و نوع حقوقی داخل پرانتز. جعبهٔ نام در سربرگ
   * عرض ثابت دارد و نام بلند با «…» بریده می‌شود؛ نام کامل در title دکمه می‌ماند.
   */
  shortCompanyName(name: string | null | undefined): string {
    const full = (name ?? '').trim();
    const short = full.replace(/[(（][^)）]*[)）]/g, ' ').replace(/^\s*شرکت\s+/, '').replace(/\s+/g, ' ').trim();
    return short || full;
  }

  ngOnInit(): void {
    // ۱. اطمینان از لود شدن لیست شرکت‌ها در هر نقطه‌ای از برنامه که سوئیچر قرار گرفته است
    if (this.companyService.availableCompanies.length === 0) {
      this.companyService.loadAvailableCompanies().subscribe(() => {
        this.cdr.markForCheck();
      });
    }

    // ۲. گوش دادن به بروزرسانی شرکت‌ها
    this.sub = this.companyService.availableCompanies$.subscribe(() => {
      this.cdr.markForCheck();
    });
  }

  ngOnDestroy(): void {
    this.sub?.unsubscribe();
  }

  toggleDropdown(event: MouseEvent): void {
    event.stopPropagation();

    // ۱. در صورتی که لیست شرکت‌ها در حال بارگذاری اولیه است
    if (this.companyService.availableCompanies.length === 0) {
      this.companyService.loadAvailableCompanies().subscribe(() => {
        if (this.isMultiCompanyUser) {
          this.isOpen = true;
        } else {
          const comp = this.companyService.activeCompany;
          this.toast.info(comp ? `حساب شما به شرکت «${comp.name}» متصل است.` : 'شرکت مجاز تعریف نشده است.');
        }
        this.cdr.markForCheck();
      });
      return;
    }

    // ۲. اگر کاربر تک‌شرکتی است، با پیام راهنما پاسخ داده می‌شود نه بی‌تفاوتی
    if (!this.isMultiCompanyUser) {
      this.notifySingleCompany();
      return;
    }

    // ۳. باز / بسته کردن منو برای کاربران چندشرکتی یا مدیران سیستم
    this.isOpen = !this.isOpen;
    this.cdr.markForCheck();
  }

  /**
   * نسخهٔ نوار برند موبایل: کاربر چندشرکتی پنجرهٔ انتخاب شرکت را می‌بیند (منوی کشویی زیر نوار برند
   * پشت سربرگ می‌رود)؛ کاربر تک‌شرکتی نام کامل شرکتش را.
   */
  openFromBrand(event: MouseEvent): void {
    event.stopPropagation();
    const decide = () => (this.isMultiCompanyUser ? this.openModal() : this.notifySingleCompany());
    if (this.companyService.availableCompanies.length === 0) {
      this.companyService.loadAvailableCompanies().subscribe(() => {
        decide();
        this.cdr.markForCheck();
      });
      return;
    }
    decide();
  }

  private notifySingleCompany(): void {
    const comp = this.companyService.activeCompany;
    this.toast.info(comp ? `فضای کاری شما به شرکت «${comp.name}» اختصاص دارد.` : 'حساب شما دسترسی تک‌شرکتی دارد.');
  }

  selectCompany(company: Company | null): void {
    void this.companyService.switchCompany(company);
    this.isOpen = false;
  }

  openModal(): void {
    this.isOpen = false;
    this.companyService.openSwitchModal();
  }

  @HostListener('document:click', ['$event'])
  onDocumentClick(event: MouseEvent): void {
    if (!this.elementRef.nativeElement.contains(event.target)) {
      this.isOpen = false;
    }
  }

  /** Escape و دکمهٔ برگشت گوشی (که Escape می‌فرستد) فهرست باز را می‌بندند */
  @HostListener('document:keydown.escape')
  onEscape(): void {
    if (this.isOpen) {
      this.isOpen = false;
      this.cdr.markForCheck();
    }
  }
}
