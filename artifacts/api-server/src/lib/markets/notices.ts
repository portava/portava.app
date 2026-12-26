/** What a person is told when something is restricted, in the five languages of the five countries and never without the English
 * text. THE TRANSLATIONS WERE NOT REVIEWED by anybody who speaks the language. The requirement `restriction_notice` stands for
 * that review, for each country, and without it the database switches nothing on. */
import { essentialsFor } from '../countryEssentials.js';
import type { Market } from './markets.js';

export const NOTICE_LANGUAGES = ['en', 'vi', 'ja', 'fil', 'th'] as const;
export type NoticeLanguage = (typeof NOTICE_LANGUAGES)[number];
export const TRANSLATIONS_REVIEWED = false;
export type RestrictedFeature = 'hosting' | 'messaging' | 'private_plan_access' | 'location_plan_join' | 'account';
interface Words { longer: string; question: string; ask: string; title: string; paused: string; because: string; facts: string; automation: string; until: string; caseNumber: string; code: string; object: string; mayBeWrong: string; features: Record<RestrictedFeature, string> }
const WORDS: Readonly<Record<NoticeLanguage, Words>> = Object.freeze({
  en: { longer: 'A restriction on your account lasts longer', question: 'A question about your phone number or email', ask: 'A contact detail that you confirmed was part of an earlier safety case. This does not mean that it was you: numbers and addresses change hands. Nothing has changed for you. Did it belong to somebody else before, or is there something we should know? You have 72 hours, and a person reads your answer.',
    title: 'A temporary restriction on your account', paused: 'We temporarily paused', because: 'Why', facts: 'What we know', automation: 'What a machine did', until: 'Until', caseNumber: 'Case number', code: 'Code', mayBeWrong: 'This can be wrong. A specialist looks at your request within 24 hours.',
    object: 'To object, open Request review in the app, or on the sign-in screen when you are signed out. You need the case number and the code. Tell us there if this number or email used to belong to somebody else.',
    features: { hosting: 'hosting', messaging: 'sending messages', private_plan_access: 'joining private plans', location_plan_join: 'joining nearby plans', account: 'your account' } },
  vi: { longer: 'Hạn chế trên tài khoản của bạn được kéo dài', question: 'Câu hỏi về số điện thoại hoặc email của bạn', ask: 'Một thông tin liên hệ mà bạn đã xác nhận từng thuộc một hồ sơ an toàn trước đây. Điều này không có nghĩa đó là bạn: số điện thoại và địa chỉ có thể đổi chủ. Không có gì thay đổi đối với bạn. Trước đây thông tin này có thuộc về người khác không, hoặc có điều gì chúng tôi nên biết không? Bạn có 72 giờ, và một người sẽ đọc câu trả lời của bạn.',
    title: 'Tài khoản của bạn bị hạn chế tạm thời', paused: 'Chúng tôi tạm dừng', because: 'Lý do', facts: 'Thông tin chúng tôi có', automation: 'Phần do máy thực hiện', until: 'Đến', caseNumber: 'Số hồ sơ', code: 'Mã', mayBeWrong: 'Quyết định này có thể sai. Một chuyên viên sẽ xem yêu cầu của bạn trong vòng 24 giờ.',
    object: 'Để phản đối, hãy mở Request review trong ứng dụng hoặc trên màn hình đăng nhập nếu bạn đã đăng xuất. Bạn cần số hồ sơ và mã. Hãy cho chúng tôi biết nếu số điện thoại hoặc email này trước đây thuộc về người khác.',
    features: { hosting: 'việc tổ chức', messaging: 'gửi tin nhắn', private_plan_access: 'tham gia kế hoạch riêng tư', location_plan_join: 'tham gia kế hoạch ở gần', account: 'tài khoản của bạn' } },
  ja: { longer: 'アカウントの制限が延長されました', question: '電話番号またはメールアドレスについての質問', ask: '確認済みの連絡先が、過去の安全上のケースに含まれていました。あなた本人だったという意味ではありません。番号やアドレスは持ち主が変わることがあります。現在、あなたの利用に変更はありません。以前ほかの人のものでしたか。ほかに知らせておきたいことはありますか。72時間以内にお答えください。担当者が読みます。',
    title: 'アカウントの一時的な制限について', paused: '次の機能を一時的に停止しました', because: '理由', facts: '確認している事実', automation: '自動処理が行ったこと', until: '期限', caseNumber: 'ケース番号', code: 'コード', mayBeWrong: 'この判断は誤っている可能性があります。担当者が24時間以内にご依頼を確認します。',
    object: '異議がある場合は、アプリ内、またはサインアウト中はサインイン画面の「Request review」を開いてください。ケース番号とコードが必要です。この電話番号やメールアドレスが以前ほかの人のものだった場合は、お知らせください。',
    features: { hosting: '主催', messaging: 'メッセージの送信', private_plan_access: '非公開プランへの参加', location_plan_join: '近くのプランへの参加', account: 'アカウント' } },
  fil: { longer: 'Pinahaba ang paghihigpit sa iyong account', question: 'Tanong tungkol sa iyong numero o email', ask: 'Ang isang contact detail na kinumpirma mo ay naging bahagi ng naunang kaso sa kaligtasan. Hindi ibig sabihin nito na ikaw iyon: nagpapalit ng may-ari ang mga numero at address. Walang nagbago para sa iyo. Dati ba itong pag-aari ng ibang tao, o may dapat ba kaming malaman? Mayroon kang 72 oras, at tao ang babasa ng sagot mo.',
    title: 'Pansamantalang paghihigpit sa iyong account', paused: 'Pansamantala naming itinigil ang', because: 'Dahilan', facts: 'Ang alam namin', automation: 'Ang ginawa ng makina', until: 'Hanggang', caseNumber: 'Numero ng kaso', code: 'Code', mayBeWrong: 'Maaaring mali ito. Titingnan ng isang espesyalista ang iyong kahilingan sa loob ng 24 na oras.',
    object: 'Para tumutol, buksan ang Request review sa app, o sa sign-in screen kung naka-sign out ka. Kailangan mo ang numero ng kaso at ang code. Sabihin sa amin kung ang numero o email na ito ay dating pag-aari ng ibang tao.',
    features: { hosting: 'pagho-host', messaging: 'pagpapadala ng mensahe', private_plan_access: 'pagsali sa mga pribadong plano', location_plan_join: 'pagsali sa mga planong malapit', account: 'iyong account' } },
  th: { longer: 'การจำกัดบัญชีของคุณถูกขยายเวลา', question: 'คำถามเกี่ยวกับหมายเลขโทรศัพท์หรืออีเมลของคุณ', ask: 'ข้อมูลติดต่อที่คุณยืนยันเคยอยู่ในกรณีความปลอดภัยก่อนหน้านี้ ไม่ได้หมายความว่าเป็นคุณ เพราะหมายเลขและที่อยู่อาจเปลี่ยนเจ้าของได้ ยังไม่มีอะไรเปลี่ยนแปลงสำหรับคุณ ข้อมูลนี้เคยเป็นของผู้อื่นหรือไม่ หรือมีสิ่งใดที่เราควรทราบหรือไม่ คุณมีเวลา 72 ชั่วโมง และจะมีคนอ่านคำตอบของคุณ',
    title: 'บัญชีของคุณถูกจำกัดชั่วคราว', paused: 'เราหยุดชั่วคราว', because: 'เหตุผล', facts: 'ข้อเท็จจริงที่เราทราบ', automation: 'สิ่งที่ระบบอัตโนมัติทำ', until: 'จนถึง', caseNumber: 'หมายเลขกรณี', code: 'รหัส', mayBeWrong: 'การตัดสินใจนี้อาจผิดพลาดได้ ผู้เชี่ยวชาญจะตรวจคำขอของคุณภายใน 24 ชั่วโมง',
    object: 'หากต้องการคัดค้าน ให้เปิด Request review ในแอป หรือที่หน้าลงชื่อเข้าใช้เมื่อคุณออกจากระบบแล้ว คุณต้องใช้หมายเลขกรณีและรหัส โปรดแจ้งเราหากหมายเลขโทรศัพท์หรืออีเมลนี้เคยเป็นของผู้อื่น',
    features: { hosting: 'การจัดกิจกรรม', messaging: 'การส่งข้อความ', private_plan_access: 'การเข้าร่วมแผนส่วนตัว', location_plan_join: 'การเข้าร่วมแผนใกล้เคียง', account: 'บัญชีของคุณ' } },
});
export interface NoticeFacts { features: readonly RestrictedFeature[]; reasons: string; facts: string; automation: string; until: Date; caseNumber: string; code: string; timeZone: string }
const dayIn = (language: NoticeLanguage, until: Date, timeZone: string): string => new Intl.DateTimeFormat(language === 'fil' ? 'en-PH' : language === 'en' ? 'en-US' : language, { timeZone, dateStyle: 'long', timeStyle: 'short', ...(language === 'th' && { calendar: 'gregory' }) }).format(until);
function inOne(language: NoticeLanguage, { features, reasons, facts, automation, until, caseNumber, code, timeZone }: NoticeFacts): string {
  const w = WORDS[language], day = dayIn(language, until, timeZone);
  return [`${w.paused}: ${features.map(feature => w.features[feature]).join(', ')}.`, `${w.because}: ${reasons}`, `${w.facts}: ${facts}`, `${w.automation}: ${automation}`, `${w.until}: ${day} (${timeZone})`, `${w.caseNumber}: ${caseNumber}`, `${w.code}: ${code}`, w.mayBeWrong, w.object].join('\n');
}
const LANGUAGE_OF: Readonly<Record<string, NoticeLanguage>> = { en: 'en', vi: 'vi', ja: 'ja', fil: 'fil', tl: 'fil', th: 'th' };
interface Reader { language?: string | null; market: Market }
/** The language the person reads the app in, else the one of the country, and always English after it. */
function inBoth(person: Reader, title: (words: Words) => string, body: (language: NoticeLanguage) => string): { title: string; body: string } {
  const own = LANGUAGE_OF[String(person.language ?? '').toLowerCase().split(/[-_]/)[0] ?? ''] ?? ({ US: 'en', VN: 'vi', JP: 'ja', PH: 'fil', TH: 'th' } as const)[person.market];
  return { title: own === 'en' ? title(WORDS.en) : `${title(WORDS[own])} / ${title(WORDS.en)}`, body: own === 'en' ? body('en') : `${body(own)}\n\n${body('en')}` };
}
export const restrictionNotice = (facts: NoticeFacts, person: Reader) => inBoth(person, words => words.title, language => inOne(language, facts));
/** The code of the first notice still counts, so it is not made or said a second time. */
export const longerNotice = ({ reason, until, caseNumber, timeZone }: { reason: string; until: Date; caseNumber: string; timeZone: string }, person: Reader) => inBoth(person, words => words.longer, language => {
  const w = WORDS[language]; return [`${w.because}: ${reason}`, `${w.until}: ${dayIn(language, until, timeZone)} (${timeZone})`, `${w.caseNumber}: ${caseNumber}`, w.object].join('\n'); });
export const questionNotice = (person: Reader) => inBoth(person, words => words.question, language => WORDS[language].ask);
/** Reasons must not lead to anybody else: who reported it, or whose number this was. */
export function namesSomebody(text: string): string | null {
  if (/[^\s@]+@[^\s@]+\.[^\s@]+/.test(text)) return 'an email address';
  if (/(^|\s)@[a-z0-9_.]{2,}/i.test(text)) return 'a handle';
  if (/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.test(text)) return 'the number of an account';
  if (/\+?\d[\d\s().-]{7,}\d/.test(text)) return 'a phone number';
  if (/https?:\/\//i.test(text)) return 'a link';
  return null;
}
/** Whom to call when somebody is in danger now: the numbers the app shows in its country facts, and the two helplines for
 * children that the brief names. */
export function emergencyNumbers(market: Market): { emergency: unknown; child: string | null } {
  return { emergency: essentialsFor(market)?.emergency ?? null, child: ({ VN: '111', JP: '189' } as Partial<Record<Market, string>>)[market] ?? null };
}
