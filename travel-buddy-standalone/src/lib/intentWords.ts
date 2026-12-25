/**
 * The words of other languages that mean the same as the English ones in compassIntent.ts: here Vietnamese and Arabic, in intentWordsEastAsia.ts Korean and Chinese. A search is read in every
 * language, whatever the language of the app: people type the words that come to them first.
 *
 * Many people type Vietnamese without its marks. Some of the bare words are other words then ("an" is in "Hội An", "do an"
 * is English), so only what stays clear without marks is listed that way, behind the bar.
 */
import type { SearchIntent } from './compassIntent.ts'; import { EAST_ASIAN_CITIES, EAST_ASIAN_SAFE, EAST_ASIAN_WORDS } from './intentWordsEastAsia.ts';

type Field = 'timeSignal' | 'category' | 'social';
const WORDS: readonly [Field, string, vietnamese: string, arabic: string][] = [
  ['timeSignal', 'tonight', 'tối nay, đêm nay | toi nay, dem nay', 'الليلة, هذه الليلة, هذا المساء, مساء اليوم'],
  ['timeSignal', 'tomorrow', 'ngày mai, sáng mai, trưa mai, chiều mai, tối mai | ngay mai, sang mai, chieu mai, toi mai', 'غدا, الغد, بكرة, بكرا'],
  ['timeSignal', 'this_weekend', 'cuối tuần | cuoi tuan', 'نهاية الأسبوع, نهاية هذا الأسبوع, الويكند'],
  // The order counts, as in English: a bar is not food.
  ['category', 'nightlife', 'về đêm, chơi đêm, quán bar, hộp đêm, vũ trường, câu lạc bộ đêm, quán nhậu, tiệc | ve dem, choi dem, hop dem, vu truong, quan nhau',
    'ليلية, سهر, سهرة, سهرات, ملهى, ملاهي, نادي ليلي, بار, بارات, حانة, حانات, حفلة, حفلات, ديسكو'],
  ['category', 'food', 'ăn, đói, nhà hàng, cà phê, ẩm thực, đặc sản, hải sản, món ngon | mon an, quan an, an sang, an trua, an toi, an uong, nha hang, ca phe, am thuc, dac san, hai san, mon ngon',
    'طعام, أكل, أكلات, مأكولات, مطعم, مطاعم, مطبخ, مقهى, مقاهي, كافيه, قهوة, فطور, إفطار, غداء, عشاء'],
  ['category', 'beach', 'biển, đảo, bơi, bãi tắm | bai bien, bo bien, tam bien, bai tam', 'شاطئ, شواطئ, بحر, ساحل, جزيرة, جزر, سباحة, سنوركل'],
  ['category', 'adventure', 'leo núi, đi bộ đường dài, phượt, mạo hiểm, phiêu lưu, lướt sóng, lặn, chèo thuyền, ngoài trời, thiên nhiên, đạp xe | leo nui, mao hiem, phieu luu, luot song, cheo thuyen, ngoai troi, thien nhien, dap xe',
    'مغامرة, مغامرات, تسلق, ركوب الأمواج, غوص, طبيعة, كاياك, تجديف, دراجات, الهواء الطلق, المشي لمسافات طويلة'],
  ['category', 'culture', 'bảo tàng, phòng tranh, triển lãm, chùa, đền, nhà thờ, văn hóa, văn hoá, nghệ thuật, lịch sử, di tích, di sản | bao tang, phong tranh, trien lam, nha tho, van hoa, nghe thuat, lich su, di tich',
    'متحف, متاحف, معرض, معارض, معبد, معابد, كنيسة, كنائس, مسجد, مساجد, ثقافة, ثقافي, ثقافية, فن, فنون, تاريخ, تاريخي, تاريخية, تراث, معالم, آثار'],
  ['social', 'solo', 'một mình | mot minh', 'وحدي, لوحدي, بمفردي, بنفسي, منفردا'],
  ['social', 'crew', 'cả nhóm, nhóm chuyến đi | ca nhom, nhom chuyen di', 'طاقم, شلة, رحلة جماعية'],
  ['social', 'group', 'nhóm, bạn bè | ban be, theo nhom', 'مجموعة, أصدقاء, أصدقائي, أصحابي'],
];
const SAFE = ['an toàn, xác minh, đáng tin, tin cậy, uy tín | an toan, xac minh, dang tin, tin cay, uy tin', 'آمن, آمنة, أمان, سلامة, موثق, موثقة, موثوق, موثوقة'] as const;
/** The cities of KNOWN_CITIES as they are written in Arabic, and those that have a Vietnamese name of their own. */
const CITIES: Readonly<Record<string, string>> = {
  Cebu: 'سيبو', Manila: 'مانيلا', Davao: 'دافاو', Makati: 'ماكاتي', Palawan: 'بالاوان', Boracay: 'بوراكاي', Bali: 'بالي',
  Bangkok: 'بانكوك, băng cốc', 'Chiang Mai': 'شيانغ ماي, تشيانغ ماي', Phuket: 'بوكيت', 'Hong Kong': 'هونغ كونغ, هونج كونج, hồng kông',
  Singapore: 'سنغافورة', Tokyo: 'طوكيو', Osaka: 'أوساكا', Kyoto: 'كيوتو', Seoul: 'سيول, سيؤول', Busan: 'بوسان', Taipei: 'تايبيه, đài bắc',
  Paris: 'باريس', London: 'لندن, luân đôn', Berlin: 'برلين', Amsterdam: 'أمستردام', Rome: 'روما', Barcelona: 'برشلونة', Lisbon: 'لشبونة',
  Madrid: 'مدريد', Vienna: 'فيينا', Prague: 'براغ', Budapest: 'بودابست', Athens: 'أثينا', Dubai: 'دبي', Istanbul: 'إسطنبول', Cairo: 'القاهرة',
  Nairobi: 'نيروبي', 'Cape Town': 'كيب تاون', Marrakech: 'مراكش', 'New York': 'نيويورك', 'Los Angeles': 'لوس أنجلوس', Miami: 'ميامي',
  Chicago: 'شيكاغو', Toronto: 'تورونتو', Vancouver: 'فانكوفر', Sydney: 'سيدني', Melbourne: 'ملبورن', Auckland: 'أوكلاند',
};

/** One space between words and at both ends; in Arabic without vowel marks and with one way to write a letter. */
const plain = (text: string): string => ` ${text.normalize('NFC').toLowerCase()
  .replace(/[\u064B-\u0652\u0640]/g, '').replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه')
  .replace(/[\s.,;:!?()"'“”«»،؛؟、。，；：！？（）‘’/|–—-]+/g, ' ').trim()} `;
/** Arabic writes "and", "in", "for" and "the" onto the word. */
const BEFORE = '(?:و|ف)?(?:ب|ل|ك)?(?:ال|ل)?';
const pattern = (list: string): RegExp => new RegExp(` (?:${list.split(/[,|]/).map((one) => {
  const words = plain(one).trim();
  return /[\u0621-\u064A]/.test(words) ? words.split(' ').map((word) => BEFORE + word.replace(/^ال/, '')).join(' ') : words;
}).join('|')}) `);

const SIGNALS = [...WORDS.map(([field, value, ...lists]) => ({ field, value, words: pattern(lists.join(',')) })), ...EAST_ASIAN_WORDS.map(([field, value, words]) => ({ field, value, words }))];
const SAFETY = pattern(SAFE.join(','));
const PLACES = [...Object.entries(CITIES).map(([city, names]) => ({ city, words: pattern(names) })), ...Object.entries(EAST_ASIAN_CITIES).map(([city, words]) => ({ city, words }))];

/** Adds what the English words of a search left open. */
export function readOtherLanguages(query: string, intent: SearchIntent): void {
  const text = plain(query);
  for (const { field, value, words } of SIGNALS) {
    if (intent[field] === undefined && words.test(text)) Object.assign(intent, { [field]: value });
  }
  if (!intent.safetyBoost && (SAFETY.test(text) || EAST_ASIAN_SAFE.test(text))) intent.safetyBoost = true;
  const place = intent.locationHint ? undefined : PLACES.find(({ words }) => words.test(text));
  if (place) intent.locationHint = place.city;
}
