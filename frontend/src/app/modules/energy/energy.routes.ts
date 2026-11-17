import { Routes } from '@angular/router';
import { energyLeaveGuard } from './energy-leave.guard';

export const ENERGY_ROUTES: Routes = [
  { path: '', redirectTo: 'requests', pathMatch: 'full' },
  {
    path: 'requests',
    loadComponent: () => import('./components/requests-page/requests-page').then(m => m.EnergyRequestsPage),
  },
  {
    path: 'enroll',
    loadComponent: () => import('./components/enroll-page/enroll-page').then(m => m.EnergyEnrollPage),
    canDeactivate: [energyLeaveGuard],
  },
  {
    path: 'targets',
    loadComponent: () => import('./components/targets-page/targets-page').then(m => m.EnergyTargetsPage),
  },
  {
    path: 'targets/:id',
    loadComponent: () => import('./components/target-detail-page/target-detail-page').then(m => m.EnergyTargetDetailPage),
  },
  {
    path: 'coverage',
    loadComponent: () => import('./components/coverage-page/coverage-page').then(m => m.EnergyCoveragePage),
  },
  {
    path: 'target-import',
    loadComponent: () => import('./components/target-import-page/target-import-page').then(m => m.EnergyTargetImportPage),
  },
  {
    path: 'karvar',
    loadComponent: () => import('./components/karvar-account-page/karvar-account-page').then(m => m.EnergyKarvarAccountPage),
    canDeactivate: [energyLeaveGuard],
  },
];
