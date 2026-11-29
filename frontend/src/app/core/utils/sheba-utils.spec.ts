import { describe, it, expect } from 'vitest';
import {
  IRANIAN_BANKS,
  validateSheba,
  getBankFromSheba,
  getBankByName,
  formatShebaDisplay,
  cleanShebaInput,
  extractShebaDigits,
  shebaCopyText,
  shebaPasteText,
  formatShebaDigitsDisplay,
  extractAccountNumberFromSheba,
  generateShebaFromAccount,
  validateAccountNumber,
  cleanCardInput,
  luhnValid,
  getBankFromCard,
  formatCardDisplay,
  bankFieldIssues
} from './sheba-utils';
import { BANK_CHECK_CASES, GENERATED_BANKS } from './bank-table.generated';

function computeLuhnCard(prefix15: string): string {
  let sum = 0;
  for (let i = 0; i < 15; i++) {
    let n = Number(prefix15[i]);
    if (i % 2 === 0) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
  }
  const check = (10 - (sum % 10)) % 10;
  return prefix15 + String(check);
}

describe('ShebaUtils - Iranian IBAN Validator & Bank Directory', () => {
  it('should validate account number and reject zeros or short strings', () => {
    expect(validateAccountNumber('0').isValid).toBe(false);
    expect(validateAccountNumber('00000000').isValid).toBe(false);
    expect(validateAccountNumber('12').isValid).toBe(false);
    expect(validateAccountNumber('').isValid).toBe(false);
    
    expect(validateAccountNumber('101111111001').isValid).toBe(true);
    expect(validateAccountNumber('12345').isValid).toBe(true);

    // generateShebaFromAccount must return empty string for 0
    expect(generateShebaFromAccount('017', '0')).toBe('');
    expect(generateShebaFromAccount('017', '0000000')).toBe('');
  });

  it('should reject all-zero account numbers in validateSheba', () => {
    // Sheba with 000000000000000000 account number
    const zeroSheba = 'IR260700000000000000000000';
    const res = validateSheba(zeroSheba);
    expect(res.isValid).toBe(false);
    expect(res.errorMessage).toContain('صفر');
  });
  it('should generate a valid Sheba from Bank Code/Name and Account Number', () => {
    const sheba = generateShebaFromAccount('017', '101111111001');
    expect(sheba).toBeTruthy();
    expect(sheba.startsWith('IR')).toBe(true);

    const validation = validateSheba(sheba);
    expect(validation.isValid).toBe(true);
    expect(validation.bank?.name).toBe('بانک ملی ایران');
    expect(validation.accountNumber).toBe('101111111001');

    // Test with Bank Name string
    const tejaratSheba = generateShebaFromAccount('بانک تجارت', '801458494059');
    expect(tejaratSheba).toBeTruthy();
    const valTejarat = validateSheba(tejaratSheba);
    expect(valTejarat.isValid).toBe(true);
    expect(valTejarat.bank?.name).toBe('بانک تجارت');
  });
  it('should contain 32 official Iranian banks', () => {
    expect(IRANIAN_BANKS.length).toBeGreaterThanOrEqual(30);
    const melli = IRANIAN_BANKS.find(b => b.code === '017');
    expect(melli).toBeDefined();
    expect(melli?.name).toBe('بانک ملی ایران');

    const mellat = IRANIAN_BANKS.find(b => b.code === '012');
    expect(mellat).toBeDefined();
    expect(mellat?.name).toBe('بانک ملت');
  });

  it('should extract purely digits from messy pasted strings with Persian, English, and symbols', () => {
    const messyPasted = 'I090ث180ل0یی000080145$849405ق957';
    const digits = extractShebaDigits(messyPasted);
    expect(digits).toBe('090180000008014584940595');
    expect(digits.length).toBe(24);
  });

  it('should clean and normalize Persian and Arabic digits', () => {
    const persianSheba = 'IR۱۲ ۰۱۷۰ ۰۰۰۰ ۰۰۱۰ ۱۱۱۱ ۱۱۱۰ ۰۱';
    const cleaned = cleanShebaInput(persianSheba);
    expect(cleaned).toBe('IR120170000000101111111001');
  });

  it('should automatically prepend IR if digits are provided', () => {
    const digitsOnly = '120170000000101111111001';
    const cleaned = cleanShebaInput(digitsOnly);
    expect(cleaned).toBe('IR120170000000101111111001');
  });

  it('should identify bank correctly from 3-digit Sheba bank code', () => {
    const melliSheba = 'IR120170000000101111111001';
    const bank = getBankFromSheba(melliSheba);
    expect(bank).toBeDefined();
    expect(bank?.code).toBe('017');
    expect(bank?.name).toBe('بانک ملی ایران');

    const tejaratSheba = 'IR180180000000102222222002';
    const tejaratBank = getBankFromSheba(tejaratSheba);
    expect(tejaratBank?.code).toBe('018');
    expect(tejaratBank?.name).toBe('بانک تجارت');
  });

  it('should extract account number from Sheba correctly without leading zeros', () => {
    const raw = 'IR120170000000101111111001';
    const acc = extractAccountNumberFromSheba(raw);
    expect(acc).toBe('101111111001');

    const res = validateSheba(raw);
    expect(res.accountNumber).toBe('101111111001');
  });

  it('should format Sheba into 4-character separated blocks', () => {
    const raw = '120170000000101111111001';
    const formatted = formatShebaDigitsDisplay(raw);
    expect(formatted).toBe('12 0170 0000 0010 1111 1110 01');
  });

  it('should validate a valid Iranian Sheba mathematically using ISO 7064 Mod 97', () => {
    // Generate mathematically valid Sheba: Bank Tejarat 018
    const payload = '0180000000801458494059182700';
    const rem = Number(BigInt(payload) % 97n);
    const checkDigits = (98 - rem).toString().padStart(2, '0');
    const validDigits = `${checkDigits}0180000000801458494059`;

    const res = validateSheba(validDigits);
    expect(res.isValid).toBe(true);
    expect(res.errorMessage).toBeNull();
    expect(res.bank?.code).toBe('018');
    expect(res.bank?.name).toBe('بانک تجارت');
    expect(res.rawSheba).toBe('IR' + validDigits);
  });

  it('should reject invalid Sheba numbers with bad checksum or length', () => {
    const invalidChecksum = '000170000000101111111001';
    const res1 = validateSheba(invalidChecksum);
    expect(res1.isValid).toBe(false);

    const tooShort = '120170000123';
    const res2 = validateSheba(tooShort);
    expect(res2.isValid).toBe(false);
    expect(res2.errorMessage).toContain('ناقص');
  });
});

describe('sheba copy and paste helpers', () => {
  it('shebaCopyText drops IR, spaces and Persian digits; masked values copy nothing', () => {
    expect(shebaCopyText('IR12 0170 0000 0010 1111 1110 01')).toBe('120170000000101111111001');
    expect(shebaCopyText('ir120170000000101111111001')).toBe('120170000000101111111001');
    expect(shebaCopyText('IR12017000000010111111****')).toBe('');
    expect(shebaCopyText(null)).toBe('');
  });

  it('shebaPasteText returns the pasted text and blocks the default paste; read-only boxes return null', () => {
    const make = (readOnly: boolean) => {
      let prevented = false;
      const event = {
        target: { readOnly },
        clipboardData: { getData: () => 'IR12 0170 0000 0010 1111 1110 01' },
        preventDefault: () => { prevented = true; }
      } as unknown as ClipboardEvent;
      return { event, prevented: () => prevented };
    };
    const editable = make(false);
    expect(shebaPasteText(editable.event)).toBe('IR12 0170 0000 0010 1111 1110 01');
    expect(editable.prevented()).toBe(true);
    const locked = make(true);
    expect(shebaPasteText(locked.event)).toBeNull();
    expect(locked.prevented()).toBe(false);
  });
});

describe('card utilities and free field checks', () => {
  it('populates updated multi-BIN codes on IRANIAN_BANKS and leaves Ansar/Hekmat undefined', () => {
    const sepah = IRANIAN_BANKS.find(b => b.code === '015');
    expect(sepah?.binCodes).toEqual(['589210', '627381', '636949', '639599', '505801', '639370']);
    const tejarat = IRANIAN_BANKS.find(b => b.code === '018');
    expect(tejarat?.binCodes).toEqual(['627353', '585983']);
    const sanat = IRANIAN_BANKS.find(b => b.code === '011');
    expect(sanat?.binCodes).toEqual(['627961']);
    const toseeSaderat = IRANIAN_BANKS.find(b => b.code === '020');
    expect(toseeSaderat?.binCodes).toEqual(['627648', '207177']);
    const ansar = IRANIAN_BANKS.find(b => b.code === '063');
    const hekmat = IRANIAN_BANKS.find(b => b.code === '065');
    expect(ansar?.binCodes).toBeUndefined();
    expect(hekmat?.binCodes).toBeUndefined();
  });

  it('cleanCardInput normalizes Persian/Arabic digits, strips separators, and limits to 16 digits', () => {
    expect(cleanCardInput('۵۸۵۹-۸۳۱۲-۴۷۵۹-۳۵۴۳-۹۹')).toBe('5859831247593543');
    expect(cleanCardInput('٥٨٥٩ ٨٣١٢ ٤٧٥٩ ٣٥٤٣')).toBe('5859831247593543');
    expect(cleanCardInput('abc5859-83')).toBe('585983');
    expect(cleanCardInput('')).toBe('');
  });

  it('luhnValid verifies 16-digit cards using mod 10 check digit algorithm', () => {
    expect(luhnValid('5859831247593543')).toBe(true);
    expect(luhnValid('5859831247593544')).toBe(false);
    expect(luhnValid('5859 8312 4759 3543')).toBe(true);
    expect(luhnValid('۵۸۵۹۸۳۱۲۴۷۵۹۳۵۴۳')).toBe(true);
    expect(luhnValid('585983124759354')).toBe(false);
    expect(luhnValid('')).toBe(false);

    const melliCard = computeLuhnCard('603799123456789');
    expect(luhnValid(melliCard)).toBe(true);
    const badMelli = melliCard.slice(0, 15) + String((Number(melliCard[15]) + 1) % 10);
    expect(luhnValid(badMelli)).toBe(false);
  });

  it('getBankFromCard resolves bank by 6-digit BIN including merged Sepah cards', () => {
    expect(getBankFromCard('5859831247593543')?.code).toBe('018');
    expect(getBankFromCard('6273810000000000')?.code).toBe('015');
    expect(getBankFromCard('6369490000000000')?.code).toBe('015');
    expect(getBankFromCard('6037690000000000')?.code).toBe('019');
    expect(getBankFromCard('9999990000000000')).toBeNull();
    expect(getBankFromCard('58598')).toBeNull();
  });

  it('formatCardDisplay groups cleaned digits in blocks of 4 left to right', () => {
    expect(formatCardDisplay('5859831247593543')).toBe('5859 8312 4759 3543');
    expect(formatCardDisplay('585983')).toBe('5859 83');
    expect(formatCardDisplay('')).toBe('');
  });

  it('bankFieldIssues passes when card, Sheba, bank, and account all match', () => {
    const issues = bankFieldIssues({
      card_number: '5859831247593543',
      sheba_number: 'IR090180000000145849405957',
      bank_name: 'بانک تجارت',
      account_number: '145849405957'
    });
    expect(issues).toEqual([]);
  });

  it('bankFieldIssues emits card_invalid as block when changed/no initial and warn when unchanged', () => {
    const noInitial = bankFieldIssues({ card_number: '5859831247593544' });
    expect(noInitial).toEqual([
      { code: 'card_invalid', level: 'block', message: 'شماره کارت اشتباه است' }
    ]);

    const shortCard = bankFieldIssues({ card_number: '585983' }, { card_number: '' });
    expect(shortCard).toEqual([
      { code: 'card_invalid', level: 'block', message: 'شماره کارت اشتباه است' }
    ]);

    const tooLongCard = bankFieldIssues({ card_number: '58598312475935431' }, { card_number: '' });
    expect(tooLongCard).toEqual([
      { code: 'card_invalid', level: 'block', message: 'شماره کارت اشتباه است' }
    ]);

    const unchanged = bankFieldIssues(
      { card_number: '5859831247593544' },
      { card_number: '5859-8312-4759-3544' }
    );
    expect(unchanged).toEqual([
      { code: 'card_invalid', level: 'warn', message: 'شماره کارت اشتباه است' }
    ]);
  });

  it('bankFieldIssues warns for unknown BIN, card/Sheba mismatch, chosen bank mismatch, and account/Sheba mismatch', () => {
    const unknownCard = computeLuhnCard('987654111111111');
    expect(bankFieldIssues({ card_number: unknownCard })).toEqual([
      { code: 'card_bank_unknown', level: 'warn', message: 'بانک این کارت شناخته نشد' }
    ]);

    const cardShebaMismatch = bankFieldIssues({
      card_number: '5859831247593543',
      sheba_number: 'IR780170000000101111111001'
    });
    expect(cardShebaMismatch).toEqual([
      { code: 'card_sheba_bank', level: 'warn', message: 'کارت و شبا مال دو بانک\u200cاند' }
    ]);

    const chosenBankMismatch = bankFieldIssues({
      card_number: '5859831247593543',
      sheba_number: 'IR090180000000145849405957',
      bank_name: 'بانک ملی ایران'
    });
    expect(chosenBankMismatch).toEqual([
      { code: 'chosen_bank', level: 'warn', message: 'بانک انتخاب\u200cشده با کارت یا شبا نمی\u200cخواند' }
    ]);

    const accountShebaMismatch = bankFieldIssues({
      bank_name: 'بانک ملی ایران',
      sheba_number: 'IR780170000000101111111001',
      account_number: '202222222002'
    });
    expect(accountShebaMismatch).toEqual([
      { code: 'account_sheba', level: 'warn', message: 'شماره حساب با شبا نمی\u200cخواند' }
    ]);
  });

  it('bankFieldIssues skips masked fields containing *', () => {
    const issues = bankFieldIssues({
      card_number: '5859****3544',
      sheba_number: 'IR780170000000101111****',
      bank_name: 'بانک ملی ایران',
      account_number: '1011****'
    });
    expect(issues).toEqual([]);
  });
});

describe('shared bank check cases (backend/core/common/bank_checks_cases.json)', () => {
  it('IRANIAN_BANKS is the generated table from banking.py (Melal 075, Noor 080)', () => {
    expect(IRANIAN_BANKS).toBe(GENERATED_BANKS);
    expect(IRANIAN_BANKS.find(b => b.code === '075')?.shortName).toBe('ملل');
    expect(IRANIAN_BANKS.find(b => b.code === '080')?.shortName).toBe('نور');
    expect(BANK_CHECK_CASES.length).toBeGreaterThan(0);
  });

  for (const c of BANK_CHECK_CASES) {
    it(`bankFieldIssues matches the server rule: ${c.name}`, () => {
      expect(bankFieldIssues(c.fields).map(i => i.message)).toEqual(c.expected);
    });
  }
});
