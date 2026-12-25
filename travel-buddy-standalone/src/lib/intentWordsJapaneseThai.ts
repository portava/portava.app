/**
 * The Japanese and Thai words for intentWords.ts. Neither writes spaces between words, so these are found anywhere in a search,
 * and a short word that is also a piece of another one stands with what tells them apart: バー (bar) is in シルバー and
 * バーベキュー, 海 (sea) in 上海 and 海外, บาร์ (bar) in บาร์เซโลนา, วัด (temple) in จังหวัด, a province. What Japanese shares with
 * Chinese is in intentWordsEastAsia.ts, and some words mean something else there: 自然醒, to wake by oneself, 展示, to show.
 */
type Field = 'timeSignal' | 'category' | 'social';

/** What has one of the words in it and means something else: a town, Shanghai, "unnatural", Zanzibar, a ministry, a province, a console. Taken out before the words are looked for. */
export const JAPANESE_THAI_OTHERS = /(?:吉祥|国分|高円|天王|祐天|豪徳)寺|[上北東南青珠黄雲]海|不自然|ซิบาร์|มาลาบาร์|มหาด|หวัด|รางวัด|คอนโซล/g;

/** A Japanese word in katakana that has none of that alphabet beside it. plain() in intentWords.ts puts a space in front of the first one. */
const alone = (word: string): string => `[^ァ-ヴー](?:${word})(?![ァ-ヴー])`;
const either = (japanese: string, thai: string): RegExp => new RegExp(`${japanese}|${thai}`);

export const JAPANESE_THAI_WORDS: readonly [Field, string, RegExp][] = [
  ['timeSignal', 'tonight', either('今晩(?!は)|今日の(?:夜|晩)|こんや|今宵', 'คืนนี้|เย็นนี้|ค่ำนี้|ค่ำคืนนี้')],
  ['timeSignal', 'tomorrow', either('明日(?!香)|あした(?!ば)|明晩', 'พรุ่งนี้|พรุ้งนี้|วันพรุ่ง')],
  ['timeSignal', 'this_weekend', either('週末|土日|しゅうまつ', 'สุดสัปดาห์|เสาร์ ?-?(?:และ)? ?อาทิตย์|วีค ?เอ็?นด์')],
  // The order counts, as in English: a bar is not food.
  ['category', 'nightlife', either(`ナイトライフ|ナイトクラブ|ビーチクラブ|${alone('クラブ|パブ|バー|ディスコ|ルーフトップ')}|(?:スポーツ|ワイン|ルーフトップ|カクテル|ビーチ|ダイニング|ショット|ジャズ)バー(?![ァ-ヴー])|カクテル|居酒屋|いざかや|飲み屋|飲みに行|飲み歩き|夜遊び|パーティー?(?!ー?ション)`,
    'เที่ยวกลางคืน|ชีวิตกลางคืน|ไน[ตท]์ ?(?:ไลฟ์|คลับ)|ผับ|บาร์(?!บี|เซ|เบ|โค้ด|เลย์)|คลับ(?!เฮ้?าส์)|ปาร์ตี้|ดิสโก้|ร้านเหล้า|เหล้า|ค็อกเทล|รูฟท็อป|สถานบันเทิง')],
  ['category', 'food', either('食べ|食事|食堂|グルメ|[ご夕昼晩朝]飯|ごはん|レストラン|カフェ(?!イン)|喫茶|コーヒー|珈琲|ランチ|ディナー|ブランチ|朝食|昼食|夕食|海の幸|ラーメン|らーめん|寿司|すし屋|料理|屋台|おいしい|美味し|名物|空腹|お腹(?:が)?(?:すい|空い)|おなか(?:が)?すい|海鮮|シーフード|デザート|スイーツ|パン屋',
    'อาหาร|กิน(?!รี|เนส|ี)|คาเฟ่|กาแฟ|มื้อ(?:เช้า|เที่ยง|เย็น|ค่ำ)|ข้าว(?:เช้า|เที่ยง|เย็น)|ทานข้าว|น่าทาน|หิว|อร่อย|ขนม|ของหวาน|ซีฟู้ด|บุฟเฟ่?ต์|ชาบู|หมูกระทะ|ก๋วยเตี๋ยว|ส้มตำ|สตรี[ทต] ?ฟู้ด')],
  ['category', 'beach', either(`${alone('ビーチ|アイランドホッピング')}|ビーチ(?:リゾート|サイド|フロント)|海(?=[でがにをへも辺水]|沿い|の(?!日|家|幸)| )|砂浜|浜辺|離島|島(?:巡|めぐ)り|無人島|南の島|泳[いぐげぎ]|水泳|シュノーケ|スノーケ`, // i18n-ignore: compared with what was typed
    'หาด(?!ใหญ่)|ทะเล(?!ทราย|สาบ|าะ)|เกาะ(?!ติด|กลุ่ม|กระแส|กง)|ว่ายน้ำ|ดำน้ำตื้น|สนอร์เกิล|สน็อ[กค]เกิ้?ล')],
  ['category', 'adventure', either(`ハイキング|トレッキング|山登り|クライミング|ボルダリング|サーフィン|ダイビング|カヤック|ラフティング|サイクリング|自転車|アウトドア|冒険|アドベンチャー|アクティビティ|自然(?![なに醒会而])|キャンプ|バンジー|ジップライン|パラグライ|滝(?![沢川本])`,
    'เดินป่า|ปีนเขา|ปีนผา|เดินเขา|ขึ้นเขา|เทรคกิ้ง|เซิร์ฟ(?!เวอร์|เว)|โต้คลื่น|ดำน้ำ|คายั[กค]|ล่องแก่ง|จักรยาน(?!ยนต์)|ผจญภัย|กลางแจ้ง|ธรรมชาติ|น้ำตก|แคมป์|แคมปิ้ง|กางเต็นท์|ซิปไลน์|ภูเขา')],
  ['category', 'culture', either(`寺院|神社|教会|大聖堂|モスク(?!ワ)|ギャラリー|展覧会|展示(?=[会館場室物品がのを ])|芸術|${alone('アート')}|歴史|史跡|遺跡|遺産|名所|旧市街|古都`,
    'พิพิธภัณฑ์|หอศิลป์|แกลเลอร|แกลลอร|นิทรรศการ|วัด(?!ผล|ไข้|ขนาด|ระยะ|ความ|ดู|ใจ|ค่า|อุณห|ตัว|สายตา)|ศาลเจ้า|โบสถ์|มัสยิด|วัฒนธรรม|ศิลปะ|ประวัติศาสตร์|โบราณ|มรดก|เมืองเก่า|เจดีย์|ปราสาท|แลนด์มาร์[กค]')],
  ['social', 'solo', either(`(?:[^0-9十][一1]人|ひとり|独り)(?:旅|で|でも|飯|飲み)|お(?:一人|ひとり)(?:様|さま)|${alone('ソロ|ソロ活')}|単独`, 'คนเดียว(?!กัน)|ลำพัง|ฉายเดี่ยว|(?:ลุย|เที่ยว)เดี่ยว')],
  ['social', 'crew', either(`旅行メンバー|旅仲間|${alone('クルー')}`, 'ทีมร่วมทริป|ก๊วน|แก๊งเพื่อน')],
  ['social', 'group', either(`友[達人]|友だち|ともだち|グループ|団体|仲間|みんなで|大勢|女子旅`, 'เพื่อน(?!บ้าน|ร่วมงาน)|กลุ่ม|หมู่คณะ|กรุ๊ป')],
];
export const JAPANESE_THAI_SAFE = either('安心|治安|信頼|信用でき|認証済|あんぜん', 'ปลอดภัย|เชื่อถือได้|น่าเชื่อถือ|ไว้ใจได้|ไว้วางใจ|ยืนยัน(?:ตัวตน)?แล้ว|ยืนยันตัวตน');

/** The cities of KNOWN_CITIES in compassIntent.ts. セブン is seven, ローマ字 the Latin letters, โรมาเนีย Romania, โรมมิ่ง roaming. */
export const JAPANESE_THAI_CITIES: Readonly<Record<string, RegExp>> = {
  Cebu: /セブ(?![ンレ])|เซบู/, Manila: /マニラ|มะนิลา/, Davao: /ダバオ|ดาเวา/, Makati: /マカティ|มากาตี/, Palawan: /パラワン|ปาลาวัน/, Boracay: /ボラカイ|โบราไกย์|โบราเคย์/, Bali: new RegExp(`${alone('バリ')}|บาหลี`),
  Bangkok: /バンコク|กรุงเทพ|กทม/, 'Chiang Mai': /チェンマイ|เชียงใหม่/, Phuket: /プーケット|ภูเก็ต/, 'Hong Kong': /ホンコン|ฮ่องกง/, Singapore: /シンガポール|สิงค์?โปร์/,
  Tokyo: /トーキョー|とうきょう|โตเกียว/, Osaka: /おおさか|โอซาก้?า/, Kyoto: /เกียวโต/, Seoul: /ソウル(?!フル|フード|ミュージック|メイト)|โซล(?![าูเ])/, Busan: /プサン|[ปพ]ูซาน/, Taipei: /タイペイ|ไทเป/,
  Paris: new RegExp(`${alone('パリ')}|ปารีส`), London: /ロンドン|ลอนดอน/, Berlin: /ベルリン|เบอร์ลิน/, Amsterdam: /アムステルダム|อัมสเตอร์ดัม/, Rome: /ローマ(?!字|ン)|โรม(?![าัิแ่]|มิ่ง)/, Barcelona: /バルセロナ|บาร์เซโลนา/, Lisbon: /リスボン|ลิสบอน/,
  Madrid: /マドリー?[ドッ]|มาดริด/, Vienna: /ウィーン|เวียนนา/, Prague: /プラハ|ปราก(?![ฏฎก])/, Budapest: /ブダペスト|บูดาเปสต์/, Athens: /アテネ|เอเธนส์/, Dubai: /ドバイ|ดูไบ/, Istanbul: /イスタンブール|อิสตันบูล/, Cairo: /カイロ(?!プラ)|ไคโร(?!แพร)/,
  Nairobi: /ナイロビ|ไนโรบี/, 'Cape Town': /ケープタウン|เคปทาวน์/, Marrakech: /マラケッ?シュ|มาร์?ราเกช/, 'New York': /ニューヨーク|นิวยอร์[กค]/, 'Los Angeles': /ロサンゼルス|ロスアンゼルス|ลอสแอนเจ/, Miami: /マイアミ|ไมอามี/,
  Chicago: /シカゴ|ชิคาโก/, Toronto: /トロント|โตรอนโต/, Vancouver: /バンクーバー|แวนคูเวอร์/, Sydney: /シドニー|ซิดนีย์/, Melbourne: /メルボルン|เมลเบิร์น/, Auckland: /オークランド|โอ๊[คก]แลนด์/,
};
