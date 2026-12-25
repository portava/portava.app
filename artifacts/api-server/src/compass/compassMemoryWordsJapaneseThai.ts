/** The words of compassMemoryLanguages.ts in Japanese and Thai, beside the names in our own list of places. Neither has spaces between words. */

/** What somebody does not like, does not eat or avoids. It must not weigh for a place. */
const REFUSED = /苦手|嫌い|きらい|好きでは|好きじゃ|好まない|好みません|避け|興味(?:が|は)?(?:ない|ありません)|アレルギー|食べられ(?:ない|ません)|食べ(?:ない|ません)|飲(?:まない|みません|めない|めません)|行きたくない|行かない|行きません|なし(?:で|の|が|に|$)|以外|(?<=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー])ng(?!\p{L})|ダメ|だめ|駄目|無理(?!な)|退屈|つまらな|より(?:も)?$|ไม่(?:ค่อย|เคย)?(?:ชอบ|สนใจ|กิน|ทาน|ดื่ม|อยาก|เอา|เที่ยว|ไป|ปลื้ม)|(?:กิน|ทาน|ดื่ม|ไป).{0,25}ไม่ได้|เกลียด|เลี่ยง|แพ้(?!ง)|ไม่ถูกกับ|งด(?!งาม)|(?<!ไม่(?:เคย)?)เบื่อ/iu;
/** The clauses that say what somebody likes. */
export const likedIn = (text: string): string =>
  text.split(/[。.!?！？\n]|(?<=[\p{Script=Han}\p{Script=Hiragana}])(?:が、|けど、?|けれど、?|一方で?、?)|(?<=(?<!何)より(?:も)?)|แต่(?!ละ)| (?=ชอบ|รัก|สนใจ|อยาก|ไม่|เลี่ยง|เกลียด|แพ้)/u).filter((clause) => !REFUSED.test(clause)).join(" 。 ");

const PUNCTUATED = (word: string) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** A word of katakana is no part of a longer one ("バー" in "ハンバーガー"), and a single character none of a compound ("海" in "海外"). */
export function japaneseWord(word: string): string {
  if (/^[\p{Script=Katakana}ー・]+$/u.test(word)) return `(?<![\\p{Script=Katakana}ー])${word}(?![\\p{Script=Katakana}ー])`;
  return /^\p{Script=Han}$/u.test(word) ? `(?<!\\p{Script=Han})${word}(?!\\p{Script=Han})` : PUNCTUATED(word);
}

/** Some Thai words are pieces of others, so each stands here with what it must not be part of: "ชา" is tea and the beginning of "ชาย" (man). Another word of up to three signs is not looked for. */
const THAI_GUARDED: Record<string, string> = {
  "ชา": "ชา(?![ก-ฮ]|ติ)", "วัด": "(?<!ห|ว)วัด(?!ผล|ระดับ|ขนาด|ใจ|ค่า)", "สวน": "สวน(?!ทาง|ล|กระแส)", "ผับ": "ผับ", "ถ้ำ": "ถ้ำ", "สปา": "สปา(?!เก|ร์)", "ยิม": "ยิม", "ทะเล": "ทะเล(?!ทราย|สาบ)", "บาร์": "บาร์(?!บี|โค้ด|เซ)", "ตลาด": "ตลาด(?!หุ้น)",
};
export const thaiWord = (word: string): string | null => THAI_GUARDED[word] ?? ([...word].length > 3 ? PUNCTUATED(word) : null);

export const JAPANESE_AND_THAI_ALSO: Record<"ja" | "th", Record<string, string>> = {
  ja: {
    "コーヒー": "coffee cafe", "カフェ": "coffee cafe", "喫茶店": "coffee cafe", "レストラン": "restaurant food", "食堂": "restaurant food", "グルメ": "restaurant food", "屋台": "street food", "食べ歩き": "street food", "海鮮": "seafood", "シーフード": "seafood", "魚介": "seafood", "ベジタリアン": "vegetarian", "菜食": "vegetarian", "ヴィーガン": "vegan", "ビーガン": "vegan",
    "ビーチ": "beach", "海": "beach", "海辺": "beach", "海水浴": "beach", "ハイキング": "hiking", "登山": "hiking", "山登り": "hiking", "トレッキング": "hiking", "自然": "nature", "森": "nature", "ナイトマーケット": "night market", "夜市": "night market", "市場": "market", "マーケット": "market", "ナイトライフ": "nightlife", "夜遊び": "nightlife", "クラブ": "nightlife club", "バー": "bar", "居酒屋": "bar", "ルーフトップバー": "rooftop bar", "静か": "quiet", "落ち着いた": "quiet",
    "眺め": "viewpoint sightseeing", "景色": "viewpoint sightseeing", "展望台": "viewpoint sightseeing", "夜景": "viewpoint sightseeing", "生演奏": "live music", "ライブ": "live music", "写真": "photography", "美術館": "museum gallery art", "博物館": "museum", "アート": "art", "温泉": "spa", "スパ": "spa", "公園": "park garden", "庭園": "garden", "島": "island", "寺": "temple", "寺院": "temple", "買い物": "shopping", "歴史": "history",
  },
  th: {
    "คาเฟ่": "coffee cafe", "ร้านกาแฟ": "coffee cafe", "กาแฟ": "coffee cafe", "ร้านอาหาร": "restaurant food", "อาหารริมทาง": "street food", "สตรีทฟู้ด": "street food", "ของกินข้างทาง": "street food", "อาหารทะเล": "seafood", "ซีฟู้ด": "seafood", "มังสวิรัติ": "vegetarian", "อาหารเจ": "vegetarian", "วีแกน": "vegan",
    "ทะเล": "beach", "ชายหาด": "beach", "หาดทราย": "beach", "เดินป่า": "hiking", "ปีนเขา": "hiking", "ภูเขา": "mountain", "ธรรมชาติ": "nature", "ตลาด": "market", "ตลาดนัด": "market", "ตลาดกลางคืน": "night market", "ตลาดนัดกลางคืน": "night market", "เที่ยวกลางคืน": "nightlife", "ผับ": "nightlife bar", "คลับ": "nightlife club", "บาร์": "bar", "รูฟท็อป": "rooftop bar", "เงียบสงบ": "quiet", "เงียบ": "quiet", "สงบ": "quiet",
    "จุดชมวิว": "viewpoint sightseeing", "ชมวิว": "viewpoint sightseeing", "วิวสวย": "viewpoint sightseeing", "ดนตรีสด": "live music", "ถ่ายรูป": "photography", "ถ่ายภาพ": "photography", "พิพิธภัณฑ์": "museum", "หอศิลป์": "gallery art", "ศิลปะ": "art", "น้ำพุร้อน": "spa", "สปา": "spa", "สวนสาธารณะ": "park garden", "สวน": "garden", "เกาะ": "island", "วัด": "temple", "ช้อปปิ้ง": "shopping", "ช็อปปิ้ง": "shopping", "ประวัติศาสตร์": "history", "ชา": "tea",
  },
};
