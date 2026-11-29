import { Pipe, PipeTransform } from '@angular/core';
import { faNumber } from '../../core/utils/fa-number';

/**
 * عدد با رقم فارسی (با جداکنندهٔ هزارگان).
 *
 * استفاده:
 *   {{ count | faNumber }}
 *   {{ seconds | faNumber: { useGrouping: false } }}
 */
@Pipe({
  name: 'faNumber',
  standalone: true,
})
export class FaNumberPipe implements PipeTransform {
  transform(value: number | string | null | undefined, options?: Intl.NumberFormatOptions): string {
    return faNumber(value, options);
  }
}
