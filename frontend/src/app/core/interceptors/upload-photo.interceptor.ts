import { HttpContextToken, HttpInterceptorFn } from '@angular/common/http';
import { from, switchMap } from 'rxjs';

import { environment } from '../../../environments/environment';
import { compressQueueFiles, rebuildFormData, unpackFormData } from '../services/offline/offline-queue-files';

/**
 * فرستنده خودش دربارهٔ اندازهٔ عکس تصمیم گرفته است (مثلاً «فایل با کیفیت اصلی» در چت)؛ این رهگیر دست نمی‌زند.
 */
export const KEEP_ORIGINAL_PHOTO = new HttpContextToken<boolean>(() => false);

/**
 * عکس‌های دوربین (JPEG) پیش از ارسالِ آنلاین هم کوچک می‌شوند، با همان قاعدهٔ صف آفلاین (بیشتر از ۲۰۰ کیلوبایت ⇒
 * اندازهٔ رسید و فاکتور، ۱۶۰۰ پیکسل WebP). پیش از این فقط مسیر آفلاین فشرده می‌کرد و عکس ۳ تا ۵ مگابایتی رسید
 * تنخواه همان‌طور روی دیسک سرور می‌نشست.
 *
 * فقط JPEG: PNG ممکن است شفافیت داشته باشد (امضا، لوگو) و WebP را خود برنامه از پیش فشرده می‌سازد.
 * شکست یا بزرگ‌تر شدن ⇒ همان فایل اصلی فرستاده می‌شود (تنها نسخهٔ عکس کاربر است).
 */
const ONLINE_PHOTO_TYPES: readonly string[] = ['image/jpeg'];

export const uploadPhotoInterceptor: HttpInterceptorFn = (req, next) => {
  const isApi = req.url.startsWith(environment.apiUrl) || req.url.startsWith('/api');
  if (req.method === 'GET' || !isApi || !(req.body instanceof FormData) || req.context.get(KEEP_ORIGINAL_PHOTO)) {
    return next(req);
  }

  const unpacked = unpackFormData(req.body);
  if (!unpacked.files.some((f) => ONLINE_PHOTO_TYPES.includes(f.type))) {
    return next(req);
  }

  return from(compressQueueFiles(unpacked.files, undefined, ONLINE_PHOTO_TYPES)).pipe(
    switchMap((files) => {
      const changed = files.some((f, i) => f.blob !== unpacked.files[i].blob);
      return next(changed ? req.clone({ body: rebuildFormData(unpacked.fields, files) }) : req);
    })
  );
};
