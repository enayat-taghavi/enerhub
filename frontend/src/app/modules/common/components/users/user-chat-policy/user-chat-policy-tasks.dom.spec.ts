// @vitest-environment jsdom
import '@angular/compiler';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ComponentFixture, TestBed, getTestBed } from '@angular/core/testing';
import { BrowserTestingModule, platformBrowserTesting } from '@angular/platform-browser/testing';
import { signal } from '@angular/core';
import { of } from 'rxjs';

import { UserChatPolicyComponent } from './user-chat-policy';
import { ApiService } from '../../../../../core/api/api.service';
import { PermissionService } from '../../../../../core/services/permission.service';
import { TasksAccessService } from '../../../../../core/services/tasks-access.service';
import { ToastService } from '../../../../../shared/components/toast/toast.component';

try {
  getTestBed().initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
} catch {}

describe('UserChatPolicyComponent Tasks Toggle (DOM)', () => {
  let fixture: ComponentFixture<UserChatPolicyComponent>;
  let component: UserChatPolicyComponent;
  let apiMock: {
    get: ReturnType<typeof vi.fn>;
    put: ReturnType<typeof vi.fn>;
  };
  let tasksAccessMock: {
    getPolicy: ReturnType<typeof vi.fn>;
    setPolicy: ReturnType<typeof vi.fn>;
  };
  let toastMock: {
    success: ReturnType<typeof vi.fn>;
    error: ReturnType<typeof vi.fn>;
  };

  async function render(tasksAllowed: boolean, userId = 18): Promise<void> {
    tasksAccessMock.getPolicy.mockResolvedValue({ user_id: userId, tasks_allowed: tasksAllowed });
    fixture = TestBed.createComponent(UserChatPolicyComponent);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('userId', userId);
    fixture.detectChanges();
    await fixture.whenStable();
    await Promise.resolve();
    await Promise.resolve();
    fixture.detectChanges();
  }

  beforeEach(async () => {
    apiMock = {
      get: vi.fn().mockReturnValue(of({ user_id: 18, chat_allowed: true, contact_scope: '' })),
      put: vi.fn().mockReturnValue(of({ user_id: 18, chat_allowed: true, contact_scope: '' })),
    };
    tasksAccessMock = {
      getPolicy: vi.fn().mockResolvedValue({ user_id: 18, tasks_allowed: true }),
      setPolicy: vi.fn().mockResolvedValue({ user_id: 18, tasks_allowed: false }),
    };
    toastMock = {
      success: vi.fn(),
      error: vi.fn(),
    };

    TestBed.resetTestingModule();
    await TestBed.configureTestingModule({
      imports: [UserChatPolicyComponent],
      providers: [
        { provide: ApiService, useValue: apiMock },
        { provide: PermissionService, useValue: { isSuperuser: signal(false) } },
        { provide: ToastService, useValue: toastMock },
        { provide: TasksAccessService, useValue: tasksAccessMock },
      ],
    }).compileComponents();
  });

  afterEach(() => {
    fixture?.destroy();
    vi.restoreAllMocks();
  });

  it('کلید «دسترسی به کارها» مقدار خوانده‌شده از getPolicy را نشان می‌دهد', async () => {
    await render(false, 18);

    expect(tasksAccessMock.getPolicy).toHaveBeenCalledWith(18);
    const toggleBtn = fixture.nativeElement.querySelector(
      '[data-testid="tasks-policy-toggle"] button'
    ) as HTMLButtonElement;
    expect(toggleBtn).not.toBeNull();
    expect(toggleBtn.getAttribute('aria-checked')).toBe('false');
    expect(toggleBtn.getAttribute('title')).toBe(
      'بستن آن فقط ساختن کار تازه و سپردن کار تازه به این کاربر را می‌بندد.'
    );
    expect(fixture.nativeElement.textContent).toContain('دسترسی به کارها');
    expect(component.tasksAllowed).toBe(false);
  });

  it('تغییر کلید «دسترسی به کارها» درخواست PUT را از طریق setPolicy می‌فرستد', async () => {
    await render(true, 18);
    tasksAccessMock.setPolicy.mockResolvedValue({ user_id: 18, tasks_allowed: false });

    const toggleBtn = fixture.nativeElement.querySelector(
      '[data-testid="tasks-policy-toggle"] button'
    ) as HTMLButtonElement;
    toggleBtn.click();
    await fixture.whenStable();
    await Promise.resolve();
    fixture.detectChanges();

    expect(tasksAccessMock.setPolicy).toHaveBeenCalledWith(18, false);
    expect(component.tasksAllowed).toBe(false);
    expect(toggleBtn.getAttribute('aria-checked')).toBe('false');
    expect(toastMock.success).toHaveBeenCalledWith('تنظیمات کارها ذخیره شد');
  });
});
