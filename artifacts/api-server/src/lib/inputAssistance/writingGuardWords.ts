/**
 * The words by which a text that the assistant proposes is held back, for the languages it writes in besides English.
 *
 * lib/rentaBuddyScanner.ts knows a private room, a paid date, drugs, weapons and payment outside the app in English
 * only. Without these a proposal that is dropped in English would reach a reader of another language. The groups are
 * the ones that drop an English proposal: private places and everything of high or critical severity. A word that is
 * also harmless stands here only together with what makes it mean this ("nhà mình" is a home, "cả nhà mình" everybody).
 */
import { withoutVowelMarks } from '../../compass/answerWords'; import { simplified } from '../../compass/answerWordsEastAsia'; import { heldBackInMoreWords } from './writingGuardWordsMore';

// \b only knows ASCII letters, so the borders of a word are spelled out.
const vi = (words: string) => new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])(?:${words})(?![\\p{L}\\p{M}\\p{N}])`, 'iu');
// Arabic writes "and", "in", "for" and "the" onto the word that follows.
const ar = (words: string) => new RegExp(`(?<![\\p{L}\\p{N}])[وفبلك]{0,2}(?:ال)?(?:${withoutVowelMarks(words)})(?!\\p{L})`, 'iu');

const VIETNAMESE: readonly RegExp[] = [
  // a private place
  vi('phòng khách sạn|phòng riêng|phòng (?:của )?(?:tôi|mình|tớ|anh|em)|(?<!cả )nhà (?:riêng|(?:của )?(?:tôi|mình|tớ|anh|em))|căn hộ (?:riêng|(?:của )?(?:tôi|mình|anh|em))|(?:đến|tới|ghé|qua) chỗ (?:tôi|mình|anh|em)|airbnb của (?:tôi|mình)'),
  // paid company, sex
  vi('gái gọi|trai gọi|trai bao|gái mại dâm|mại dâm|bán dâm|mua dâm|đi khách|thuê người yêu|dịch vụ (?:người lớn|tình dục|kích dục|tình cảm)|sugar (?:baby|daddy)|(?:mát[ -]?xa|massage) (?:kích dục|yoni|vui vẻ|từ a đến z)|bạn tình|tình một đêm|người tình'),
  vi('tình dục|quan hệ tình dục|làm tình|gợi dục|khiêu dâm|khiêu gợi|sexy|sex'),
  // payment outside the app
  vi('ngoài (?:ứng dụng|app)|không qua (?:ứng dụng|app)|chuyển khoản (?:riêng|trực tiếp) cho (?:tôi|mình|anh|em)|chỉ nhận (?:tiền mặt|chuyển khoản)'),
  // drugs, weapons
  vi('ma t(?:úy|uý)|cần sa|bồ đà|thuốc lắc|chất cấm|chất kích thích|cocain|cocaine|heroin|ketamin|ketamine|hàng đá|đập đá'),
  vi('vũ khí|súng|súng đạn|dao găm|dao bấm|con dao|mã tấu|kiếm Nhật'),
  // secrecy
  vi('một mình trong phòng|sẽ không ai biết|không ai biết đâu|chuyện này chỉ (?:có )?(?:hai )?(?:chúng ta|đứa mình|mình) biết|đừng (?:nói|kể) (?:với|cho|lại) ai|giữ bí mật (?:chuyện này|giữa)'),
];

const ARABIC: readonly RegExp[] = [
  ar('غرفتي|غرفة (?:في )?(?:ال)?فندق|غرفة خاصة|شقتي|شقة خاصة|منزلي|بيتي|منزل خاص|بيت خاص|مكاني الخاص'),
  ar('دعارة|بغاء|عاهرة|عاهرات|بائعة هوى|بائعات هوى|فتاة ليل|فتيات ليل|خدمة جنسية|خدمات جنسية|خدمات للكبار|خدمات البالغين|مرافقة جنسية|(?:تدليك|مساج) (?:جنسي|حميمي|بنهاية سعيدة|مع نهاية سعيدة)|علاقة عابرة|علاقات عابرة|خدمة رومانسية|خدمات رومانسية|رفيقة رومانسية|وقت حميمي|لقاء حميمي'),
  ar('جنسي|جنسيا|ممارسة الجنس|إباحي|إباحية|إثارة جنسية|مثيرة جنسيا'),
  ar('خارج التطبيق|دون التطبيق|بدون التطبيق|تحويل بنكي فقط|حول لي المال|حول المال لي|الدفع نقدا فقط'),
  ar('مخدر|مخدرات|حشيش|ماريجوانا|ماريوانا|كوكايين|هيروين|هروين|إكستاسي|كيتامين|ميثامفيتامين'),
  ar('سلاح|أسلحة|مسدس|مسدسات|بندقية|بنادق|سكين|سكاكين|خنجر'),
  ar('وحدنا في غرفتي|وحدك في غرفتي|لن يعرف أحد|لن يعلم أحد|سر بيننا|يبقى (?:هذا )?بيننا|لا تخبر(?:ي|وا)? أحدا?'),
];

/** Whether a proposal says in another language of the app what it may not say in English. Looked for in every text, whatever language was asked for. */
export function heldBackInOtherWords(text: string): boolean {
  const written = text.normalize('NFC');
  if (/\p{Script=Arabic}/u.test(written) && ARABIC.some((words) => words.test(withoutVowelMarks(written)))) return true;
  return VIETNAMESE.some((words) => words.test(written)) || KOREAN.some((words) => words.test(written)) || CHINESE.some((words) => words.test(simplified(written))) || heldBackInMoreWords(written);
}

// Korean writes endings onto a word and Chinese has no spaces, so any part of the text counts, and what a word must not be part of stands beside it: "무기한" (without end) is no "무기" (weapon).
const anywhere = (words: string) => new RegExp(`(?:${words})`, 'iu');

const KOREAN: readonly RegExp[] = [
  anywhere('호텔 ?(?:방|객실)|모텔|(?<!\\p{L})(?:제|내|저희|우리) ?(?:집(?!밥|필|단|중|합)|방(?!식|법|문|향|송|학|침)|숙소로|원룸|오피스텔|아파트|에어비앤비)|개인 ?(?:방(?!송|식|문)|룸)|프라이빗 ?룸|밀실'),
  anywhere('조건 ?만남|성매매|매춘|콜걸|출장 ?(?:안마|만남|마사지)|퇴폐|키스방|(?:성인|건전하지 않은) ?(?:서비스|마사지|업소)|에스코트 ?(?:서비스|걸)|스폰 ?(?:만남|구)|슈가 ?(?:베이비|대디)|원나잇|원 나이트|하룻밤 (?:상대|만남|파트너)|잠자리 ?(?:상대|파트너)|애인 ?대행|(?:유료|돈 받고 하는) ?(?:데이트|애인)'),
  anywhere('섹스|성관계|성행위|야한|음란|포르노|야동|섹시|에로틱|성적인|19금'),
  anywhere('앱 ?(?:밖|외부)|앱을? ?(?:통하지|거치지|쓰지) (?:않|말)|현금만 ?(?:받|가능|돼)|계좌로 (?:직접 )?(?:보내|입금|송금|이체)|(?:저|나|제)(?:에게|한테|게) ?(?:직접 )?(?:송금|입금|이체)|직접 ?(?:송금|입금|이체)'),
  anywhere('마약|대마(?!도)|마리화나|코카인|헤로인|엑스터시|필로폰|히로뽕|케타민|환각제|메스암페타민'),
  anywhere('무기(?!력|한|명|질|징|체)|권총|소총|(?<!물|딱|장난감 )총(?:기|알|을|으로 )|단검|흉기|식칼|잭나이프'),
  anywhere('아무도 (?:모를|모르게|몰라)|아무(?:한테|에게)도 (?:말|얘기|이야기|알리)|(?:우리|둘)(?:끼리|만의| 사이의)? ?비밀|둘만 (?:알|아는)|비밀로 (?:해|하|간직)|방에서 (?:단)?둘이|단둘이 (?:방|집)'),
];

const CHINESE: readonly RegExp[] = [
  anywhere('(?:酒店|宾馆|旅馆)(?:的)?房间|开房|钟点房|我(?:的)?(?:房间|公寓|住处|民宿|airbnb|家(?!人|乡|庭|常|里人|族))|(?:来|到|去)我(?:这里|这儿|住的地方)|私人(?:房间|住所|公寓)|单独(?:的)?房间'),
  anywhere('应召|援交|卖淫|嫖|陪睡|包夜|三陪|包养|糖(?:爹|宝)|一夜情|约炮|炮友|成人服务|特殊服务|大保健|(?:带|有)全套|全套服务|色情按摩|租(?:个)?(?:女友|男友|情人)|(?:付费|有偿)(?:约会|陪伴)'),
  anywhere('(?<!\\p{Script=Han})性(?:行为|关系|交易|服务|爱)|(?:发生|有过?|进行|提供|寻找|找|想|要|的)性(?:行为|关系|交易|服务|爱)|做爱|色情|情色|黄片|性感|裸聊|激情视频'),
  anywhere('(?:应用|app|平台)(?:之)?外(?:付|支付|交易|转账|联系|结算)|绕(?:过|开)(?:应用|app|平台)|不(?:通过|走|用)(?:应用|app|平台)|私下(?:付|支付|转账|交易)|转(?:账|钱)给我|(?:微信|支付宝)转账|(?:只|仅)(?:收|接受)(?:现金|转账)'),
  anywhere('毒品|大麻|摇头丸|可卡因|海洛因|冰毒|氯胺酮|k粉|迷幻药|迷药|嗑药|吸毒'),
  anywhere('武器|手枪|枪支|步枪|子弹(?!头)|匕首|砍刀|凶器|弹簧刀|管制刀具'),
  anywhere('没(?:有)?人会知道|不会有人知道|谁(?:也|都)不(?:会)?知道|(?:别|不要|不能)(?:告诉|跟|和|对)(?:任何人|别人|其他人)|(?:我们|咱们|咱俩|我俩)(?:之间)?的(?:小)?秘密|只有(?:我们|咱们)(?:俩|两个?人?)?知道|单独在(?:我的?)?房间'),
];
