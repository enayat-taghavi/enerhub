import { Component } from '@angular/core';
import { RouterOutlet } from '@angular/router';

/** ریشه‌ی پرتال مشترکین */
@Component({
  selector: 'portal-root',
  imports: [RouterOutlet],
  template: '<router-outlet />',
})
export class PortalApp {}
