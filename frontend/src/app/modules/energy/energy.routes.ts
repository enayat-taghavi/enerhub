import { Routes } from '@angular/router';
import { EnergySamplePage } from './components/sample-page/sample-page';

export const ENERGY_ROUTES: Routes = [
  { path: '', redirectTo: 'sample', pathMatch: 'full' },
  { path: 'sample', component: EnergySamplePage },
];
