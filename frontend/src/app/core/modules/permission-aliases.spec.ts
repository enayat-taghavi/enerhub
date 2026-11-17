import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { expandPermissionAliases, getPermissionAliases, permissionAlias } from './permission-aliases';
import { hasRoutePermission } from '../auth/auth.guard';
import { fakeModule, useFakeModules } from './testing/fake-modules';

// گام ۸: ارجاع بین‌ماژولی مجوز با alias؛ با دو ماژول ساختگی، مستقل از ماژول‌های نصب‌شده‌ی بیلد.
// ثبت همین رفتار برای ماژول‌های واقعی: cross-module-specs/permission-aliases.characterization.spec.ts
describe('permission aliases (step 8)', () => {
  let restore: () => void;

  // alpha توانایی‌ها را اعلام می‌کند؛ beta صفحه‌اش را با توکن alias می‌بندد
  const alpha = fakeModule('alpha', {
    extensions: {
      permissionAliases: {
        approver: ['can_approve_alpha'],
        viewer: ['view_alpha', 'view_alpha_all'],
      },
    },
  });
  const beta = fakeModule('beta', {
    extensions: { permissionAliases: { approver: ['can_approve_beta', 'can_approve_alpha'] } },
    routeAccess: {
      guardAccessPermissions: [],
      loginPermissions: [],
      loginActiveAppModule: 'beta',
      resolveLoginRoute: () => '/app/beta/dashboard',
      pagePermissions: {
        'beta-approvals': [permissionAlias('approver')],
        'beta-reports': [permissionAlias('viewer'), 'view_beta_reports'],
      },
    },
  });

  beforeEach(() => {
    restore = useFakeModules(alpha, beta);
  });

  afterEach(() => restore());

  it('کدهای اعلام‌شده‌ی همه‌ی ماژول‌های نصب‌شده را بی‌تکرار جمع می‌کند', () => {
    expect(getPermissionAliases('approver')).toEqual(['can_approve_alpha', 'can_approve_beta']);
    expect(getPermissionAliases('viewer')).toEqual(['view_alpha', 'view_alpha_all']);
    expect(getPermissionAliases('no_such_capability')).toEqual([]);
  });

  it('توکن ناشناخته حذف و کد عادی دست‌نخورده می‌ماند', () => {
    expect(expandPermissionAliases(['perm_x', permissionAlias('no_such_capability'), 'perm_x'])).toEqual(['perm_x']);
    expect(expandPermissionAliases([permissionAlias('viewer'), 'perm_x'])).toEqual(['view_alpha', 'view_alpha_all', 'perm_x']);
  });

  it('گارد مسیر توکن‌های alias را باز می‌کند', () => {
    expect(hasRoutePermission('beta-approvals', ['can_approve_alpha'])).toBe(true);
    expect(hasRoutePermission('beta-approvals', ['can_approve_beta'])).toBe(true);
    expect(hasRoutePermission('beta-approvals', ['view_alpha'])).toBe(false);
    expect(hasRoutePermission('beta-reports', ['view_alpha_all'])).toBe(true);
    expect(hasRoutePermission('beta-reports', ['view_beta_reports'])).toBe(true);
    expect(hasRoutePermission('beta-reports', ['view_sys_users'])).toBe(false);
  });

  it('ماژولی که نصب نیست سهمی در alias ندارد', () => {
    restore();
    restore = useFakeModules(beta);
    expect(getPermissionAliases('viewer')).toEqual([]);
    expect(getPermissionAliases('approver')).toEqual(['can_approve_beta', 'can_approve_alpha']);
    // بی ماژول اعلام‌کننده، توکن به هیچ کدی باز نمی‌شود و صفحه برای همه بسته می‌ماند
    expect(hasRoutePermission('beta-reports', ['view_alpha'])).toBe(false);
  });
});
