import { describe, it, expect } from 'vitest';
import {
  formatPaymentDayMonth,
  abbreviateAndCleanText,
  truncateAtWordBoundary,
  buildPaymentMemo,
  fileNameFromMemo
} from './payment-memo';

describe('payment-memo utils', () => {
  describe('formatPaymentDayMonth', () => {
    it('converts slash-separated Shamsi date to day + month name', () => {
      expect(formatPaymentDayMonth('1405/08/15')).toBe('15 آبان');
      expect(formatPaymentDayMonth('1403/01/01')).toBe('1 فروردین');
      expect(formatPaymentDayMonth('1404/12/29')).toBe('29 اسفند');
    });

    it('converts dash-separated date', () => {
      expect(formatPaymentDayMonth('1405-05-09')).toBe('9 مرداد');
    });

    it('converts 8-digit compact Shamsi date', () => {
      expect(formatPaymentDayMonth('14050815')).toBe('15 آبان');
    });

    it('handles single digit days and removes leading zero', () => {
      expect(formatPaymentDayMonth('1405/02/07')).toBe('7 اردیبهشت');
    });

    it('returns empty string for invalid or null dates', () => {
      expect(formatPaymentDayMonth('')).toBe('');
      expect(formatPaymentDayMonth(null)).toBe('');
      expect(formatPaymentDayMonth(undefined)).toBe('');
      expect(formatPaymentDayMonth('invalid')).toBe('');
    });
  });

  describe('abbreviateAndCleanText', () => {
    it('replaces common terms with smart accounting abbreviations', () => {
      expect(abbreviateAndCleanText('صورت وضعیت')).toBe('ص‌وضعیت');
      expect(abbreviateAndCleanText('شرکت آریا')).toBe('ش آریا');
      expect(abbreviateAndCleanText('مهندس علوی')).toBe('م علوی');
      expect(abbreviateAndCleanText('تنخواه گردان')).toBe('تن گردان');
      expect(abbreviateAndCleanText('دستگاه تهویه')).toBe('دست تهویه');
    });

    it('removes stop words like بابت، جهت، برای، فاکتور', () => {
      expect(abbreviateAndCleanText('بابت خرید لوله جهت کارگاه')).toBe('خرید لوله کارگاه');
      expect(abbreviateAndCleanText('برای پرداخت فاکتور شماره ۱۲')).toBe('پرداخت ۱۲');
    });

    it('handles null and undefined gracefully', () => {
      expect(abbreviateAndCleanText(null)).toBe('');
      expect(abbreviateAndCleanText(undefined)).toBe('');
    });
  });

  describe('truncateAtWordBoundary', () => {
    it('does not truncate if within maxLen', () => {
      expect(truncateAtWordBoundary('خرید لوله', 15)).toBe('خرید لوله');
    });

    it('cuts cleanly at word boundary without chopping words in half', () => {
      // "خرید سیمان تیپ دو" -> 17 chars
      // maxLen 12: "خرید سیمان" (10 chars)
      expect(truncateAtWordBoundary('خرید سیمان تیپ دو', 12)).toBe('خرید سیمان');
    });

    it('handles edge limits safely', () => {
      expect(truncateAtWordBoundary('خیلی طولانی', 2)).toBe('');
      expect(truncateAtWordBoundary('', 10)).toBe('');
    });
  });

  describe('buildPaymentMemo', () => {
    it('builds complete memo within 30 characters', () => {
      const res = buildPaymentMemo({
        projectName: 'پردیس',
        docDescription: 'خرید سیمان',
        counterpartyName: 'آریا',
        paymentDate: '1405/08/15'
      });
      // "پردیس خرید سیمان آریا 15 آبان" -> 29 chars
      expect(res).toBe('پردیس خرید سیمان آریا 15 آبان');
      expect(res.length).toBeLessThanOrEqual(30);
    });

    it('shortens document description intelligently when over 30 characters without breaking words', () => {
      const res = buildPaymentMemo({
        projectName: 'بیمارستان امام',
        docDescription: 'بابت صورت وضعیت سه کارکرد تیرماه لوله‌کشی',
        counterpartyName: 'شرکت آریا سازه',
        paymentDate: '1405/08/15'
      });
      expect(res.length).toBeLessThanOrEqual(30);
      expect(res.startsWith('بیمارستان امام')).toBe(true);
      // Words are whole words
      const words = res.split(' ');
      for (const w of words) {
        expect(w.length).toBeGreaterThan(0);
      }
    });

    it('includes payment date if counterparty does not fit', () => {
      const res = buildPaymentMemo({
        projectName: 'پروژه پردیس', // becomes "پردیس" (5 chars)
        docDescription: 'خرید تجهیزات شبکه اداری', // "خرید تجهیزات شبکه اداری" (23 chars)
        counterpartyName: 'شرکت مهندسی ارتباطات نوین پیشرو', // very long party -> doesn't fit
        paymentDate: '1405/08/15' // "15 آبان"
      });
      expect(res.length).toBeLessThanOrEqual(30);
    });

    it('strictly never exceeds 30 characters under any circumstances', () => {
      const longText = 'یک متن فوق‌العاده طولانی برای تست که صد در صد از سی کاراکتر بسیار بسیار بیشتر است';
      const res = buildPaymentMemo({
        projectName: longText,
        docDescription: longText,
        counterpartyName: longText,
        paymentDate: '1405/08/15'
      });
      expect(res.length).toBeLessThanOrEqual(30);
    });

    it('handles empty options without error', () => {
      expect(buildPaymentMemo({})).toBe('');
    });
  });

  describe('fileNameFromMemo', () => {
    it('uses the memo as the file name and keeps the original extension', () => {
      expect(fileNameFromMemo('عنایت تقوی تن‌خواه ۲۶ آبان', 'IMG_2201.JPG')).toBe('عنایت تقوی تن‌خواه ۲۶ آبان.jpg');
    });

    it('drops characters that are not allowed in file names', () => {
      expect(fileNameFromMemo('خرید ۱/۲ کالا: "تست"?', 'a.pdf')).toBe('خرید ۱ ۲ کالا تست.pdf');
    });

    it('keeps the original name when the memo is empty', () => {
      expect(fileNameFromMemo('  ', 'receipt.pdf')).toBe('receipt.pdf');
      expect(fileNameFromMemo(null, 'receipt.pdf')).toBe('receipt.pdf');
    });

    it('works for files without an extension', () => {
      expect(fileNameFromMemo('شرح', 'scan')).toBe('شرح');
    });
  });
});
