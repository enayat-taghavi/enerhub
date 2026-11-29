import { Pipe, PipeTransform } from '@angular/core';
import { statusLabel } from '../../core/modules/status-sets';

/**
 * برچسب کوتاه وضعیت از دامنه‌های ماژول‌ها (extension `statusSets`).
 *
 * استفاده:
 *   {{ inv.status | statusLabel:'invoice' }}
 */
@Pipe({
  name: 'statusLabel',
  standalone: true,
})
export class StatusLabelPipe implements PipeTransform {
  transform(value: string | null | undefined, domain: string, fallback?: string | null): string {
    return statusLabel(domain, value, fallback);
  }
}
