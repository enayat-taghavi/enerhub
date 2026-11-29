// فایل ساخته‌شده — دستی ویرایش نشود.
// منبع: backend/core/common/banking.py و backend/core/common/bank_checks_cases.json
// ساخت دوباره: python scripts/gen_bank_table.py (نگهبان ۶۴ ناهمسانی را می‌گیرد)

export interface GeneratedBankRow {
  code: string;
  binCodes?: string[];
  name: string;
  shortName: string;
  icon?: string;
}

export const GENERATED_BANKS: GeneratedBankRow[] = [
  { code: "010", binCodes: ["636795"], name: "بانک مرکزی جمهوری اسلامی ایران", shortName: "مرکزی", icon: "🏛️" },
  { code: "011", binCodes: ["627961"], name: "بانک صنعت و معدن", shortName: "صنعت و معدن", icon: "🏭" },
  { code: "012", binCodes: ["610433", "991975"], name: "بانک ملت", shortName: "ملت", icon: "🔴" },
  { code: "013", binCodes: ["589463"], name: "بانک رفاه کارگران", shortName: "رفاه", icon: "🔵" },
  { code: "014", binCodes: ["628023"], name: "بانک مسکن", shortName: "مسکن", icon: "🏠" },
  { code: "015", binCodes: ["589210", "627381", "636949", "639599", "505801", "639370"], name: "بانک سپه", shortName: "سپه", icon: "⭐" },
  { code: "016", binCodes: ["603770", "639217"], name: "بانک کشاورزی", shortName: "کشاورزی", icon: "🌾" },
  { code: "017", binCodes: ["603799"], name: "بانک ملی ایران", shortName: "ملی", icon: "🦁" },
  { code: "018", binCodes: ["627353", "585983"], name: "بانک تجارت", shortName: "تجارت", icon: "🔷" },
  { code: "019", binCodes: ["603769"], name: "بانک صادرات ایران", shortName: "صادرات", icon: "💎" },
  { code: "020", binCodes: ["627648", "207177"], name: "بانک توسعه صادرات ایران", shortName: "توسعه صادرات", icon: "🚢" },
  { code: "021", binCodes: ["627760"], name: "پست بانک ایران", shortName: "پست بانک", icon: "📮" },
  { code: "022", binCodes: ["502908"], name: "بانک توسعه تعاون", shortName: "توسعه تعاون", icon: "🤝" },
  { code: "053", binCodes: ["627488", "502910"], name: "بانک کارآفرین", shortName: "کارآفرین", icon: "💼" },
  { code: "054", binCodes: ["622106", "639194", "627884"], name: "بانک پارسیان", shortName: "پارسیان", icon: "🌸" },
  { code: "055", binCodes: ["627412"], name: "بانک اقتصاد نوین", shortName: "اقتصاد نوین", icon: "🌐" },
  { code: "056", binCodes: ["621986"], name: "بانک سامان", shortName: "سامان", icon: "🌊" },
  { code: "057", binCodes: ["502229", "639347"], name: "بانک پاسارگاد", shortName: "پاسارگاد", icon: "🏛️" },
  { code: "058", binCodes: ["639607"], name: "بانک سرمایه", shortName: "سرمایه", icon: "📊" },
  { code: "059", binCodes: ["639346"], name: "بانک سینا", shortName: "سینا", icon: "💠" },
  { code: "060", binCodes: ["606373"], name: "بانک قرض‌الحسنه مهر ایران", shortName: "مهر ایران", icon: "☀️" },
  { code: "061", binCodes: ["502806", "504706"], name: "بانک شهر", shortName: "شهر", icon: "🏙️" },
  { code: "062", binCodes: ["636214"], name: "بانک آینده", shortName: "آینده", icon: "🔮" },
  { code: "063", name: "بانک انصار (ادغام در سپه)", shortName: "انصار", icon: "⭐" },
  { code: "064", binCodes: ["505416"], name: "بانک گردشگری", shortName: "گردشگری", icon: "🧭" },
  { code: "065", name: "بانک حکمت ایرانیان (ادغام در سپه)", shortName: "حکمت", icon: "⭐" },
  { code: "066", binCodes: ["502938"], name: "بانک دی", shortName: "دی", icon: "🦅" },
  { code: "069", binCodes: ["505785"], name: "بانک ایران زمین", shortName: "ایران زمین", icon: "🌍" },
  { code: "070", binCodes: ["504172"], name: "بانک قرض‌الحسنه رسالت", shortName: "رسالت", icon: "🌿" },
  { code: "075", binCodes: ["606256"], name: "موسسه اعتباری ملل", shortName: "ملل", icon: "🏢" },
  { code: "078", binCodes: ["585947"], name: "بانک خاورمیانه", shortName: "خاورمیانه", icon: "🗺️" },
  { code: "080", binCodes: ["507677"], name: "موسسه اعتباری نور", shortName: "نور", icon: "💡" },
  { code: "095", name: "بانک ایران و ونزوئلا", shortName: "ایران و ونزوئلا", icon: "🏦" },
];

export const MISMATCH_CARD_INVALID = "شماره کارت اشتباه است";
export const MISMATCH_CARD_SHEBA_BANK = "کارت و شبا مال دو بانک‌اند";
export const MISMATCH_CHOSEN_BANK = "بانک انتخاب‌شده با کارت یا شبا نمی‌خواند";
export const MISMATCH_ACCOUNT_SHEBA = "شماره حساب با شبا نمی‌خواند";
export const MISMATCH_CARD_IBAN = "شبای این کارت با شبای واردشده یکی نیست";
export const MAX_MISMATCH_WARNINGS = 10;

export function ownerNameMismatchText(owner?: string | null): string {
  return "نام صاحب حساب «" + (owner || '').trim() + "» با نام شخص نمیخواند";
}

export interface BankCheckCase {
  name: string;
  fields: { sheba_number: string; account_number: string; card_number: string; bank_name: string };
  expected: string[];
}

/** نمونه‌های مشترک قاعدهٔ ناسازگاری (همان‌ها که test_banking.py سرور می‌آزماید). */
export const BANK_CHECK_CASES: BankCheckCase[] = [
  { name: "consistent", fields: { sheba_number: "IR450120000000101111111001", account_number: "0101111111001", card_number: "6104330000000003", bank_name: "بانک ملت" }, expected: [] },
  { name: "account_vs_sheba", fields: { sheba_number: "IR450120000000101111111001", account_number: "999999", card_number: "", bank_name: "بانک ملت" }, expected: ["شماره حساب با شبا نمی‌خواند"] },
  { name: "card_bank_vs_sheba_bank", fields: { sheba_number: "IR450120000000101111111001", account_number: "", card_number: "5859831247593543", bank_name: "" }, expected: ["کارت و شبا مال دو بانک‌اند"] },
  { name: "chosen_bank_wrong", fields: { sheba_number: "IR450120000000101111111001", account_number: "", card_number: "", bank_name: "بانک تجارت" }, expected: ["بانک انتخاب‌شده با کارت یا شبا نمی‌خواند"] },
  { name: "invalid_card", fields: { sheba_number: "IR450120000000101111111001", account_number: "", card_number: "6104330000000001", bank_name: "بانک ملت" }, expected: ["شماره کارت اشتباه است"] },
  { name: "masked_values_ignored", fields: { sheba_number: "IR450120000000101111111001", account_number: "********1001", card_number: "************1234", bank_name: "بانک ملت" }, expected: [] },
  { name: "melli_sheba_with_tejarat_card_and_melli_bank", fields: { sheba_number: "IR780170000000101111111001", account_number: "", card_number: "5859831247593543", bank_name: "بانک ملی ایران" }, expected: ["کارت و شبا مال دو بانک‌اند", "بانک انتخاب‌شده با کارت یا شبا نمی‌خواند"] },
];
