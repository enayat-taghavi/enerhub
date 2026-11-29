import { inject } from '@angular/core';
import { CanActivateFn, Routes } from '@angular/router';
import { map } from 'rxjs';
import { ActiveCompanyService } from '../../core/services/active-company.service';
import { energyLeaveGuard } from './energy-leave.guard';

const ensureStaffCompany: CanActivateFn = () => {
  const companies = inject(ActiveCompanyService, { optional: true });
  return companies ? companies.ensureCompanyReady().pipe(map(() => true)) : true;
};

export const ENERGY_ROUTES: Routes = [
  { path: '', redirectTo: 'requests', pathMatch: 'full' },
  {
    path: 'requests',
    canActivate: [ensureStaffCompany],
    loadComponent: () => import('./components/requests-page/requests-page').then(m => m.EnergyRequestsPage),
  },
  {
    path: 'enroll',
    canActivate: [ensureStaffCompany],
    loadComponent: () => import('./components/enroll-page/enroll-page').then(m => m.EnergyEnrollPage),
    canDeactivate: [energyLeaveGuard],
  },
  {
    path: 'targets',
    canActivate: [ensureStaffCompany],
    loadComponent: () => import('./components/targets-page/targets-page').then(m => m.EnergyTargetsPage),
  },
  {
    path: 'targets/:id',
    canActivate: [ensureStaffCompany],
    loadComponent: () => import('./components/target-detail-page/target-detail-page').then(m => m.EnergyTargetDetailPage),
  },
  {
    path: 'coverage',
    canActivate: [ensureStaffCompany],
    loadComponent: () => import('./components/coverage-page/coverage-page').then(m => m.EnergyCoveragePage),
  },
  {
    path: 'target-import',
    canActivate: [ensureStaffCompany],
    loadComponent: () => import('./components/target-import-page/target-import-page').then(m => m.EnergyTargetImportPage),
  },
  {
    path: 'karvar',
    canActivate: [ensureStaffCompany],
    loadComponent: () => import('./components/karvar-account-page/karvar-account-page').then(m => m.EnergyKarvarAccountPage),
    canDeactivate: [energyLeaveGuard],
  },
];
