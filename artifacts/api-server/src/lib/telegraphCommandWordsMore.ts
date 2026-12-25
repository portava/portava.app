/**
 * The questions of telegraphCommandTexts.ts in Spanish, Portuguese, French, Japanese and Thai.
 *
 * The three Romance languages share many words and have one list. The first row that fits wins, so what can stand in any
 * question ("plan" and "today") comes behind what says more exactly what is asked for.
 */
import { anywhere, isRomance, looksEnglish, looksVietnamese, plainJapanese, plainLatin, plainThai, wholeWords } from "../compass/writtenForms.js";
import type { TelegraphIntent } from "../routes/telegraphCommands.js";

const raw = String.raw;
/** The command, a word that asks for it, and one that has to stand beside it. */
type Row = readonly [intent: TelegraphIntent, first: RegExp, second?: RegExp];

const DAY = wholeWords(raw`hoy|(?:esta|la) (?:noche|tarde)|esta mañana|mañana|a noite|(?:el|mi|un|nuestro|todo el) día|(?:el |este |fin de )(?:finde|semana)|hoje|amanhã|esta noite|(?:o|meu|um|nosso) dia|fim de semana|aujourd'hui|demain|ce soir|cette nuit|(?:ma|la|une|notre) (?:journée|soirée)|week-end|lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche|lunes|martes|miércoles|jueves|viernes|sábado|domingo`);
const PLAN = wholeWords("plan|itinerario|itinerarios|viaje|agenda|plano|roteiro|viagem|programação|programme|planning|itinéraire|voyage");
const ROMANCE_ROWS: readonly Row[] = [
  ["find_food", wholeWords(raw`comer|comemos|comida|cenar|cenamos|cena|almorzar|almuerzo|desayun\p{L}+|hambre|tapas|restaurantes?|jantar|almoç\p{L}+|café da manhã|lanch\p{L}+|fome|manger|mange|mangeons|repas|dîner|déjeuner|petit-déjeuner|restos?|restaurants?|faim|brunch`)],
  ["fix_schedule_conflict", wholeWords(raw`conflictos?|conflitos?|conflits?|se (?:solapan?|superponen?|pisan|cruzan)|solapamientos?|a la misma hora|al mismo tiempo|sobrepo\p{L}+|sobreposição|no mesmo horário|ao mesmo tempo|chocam|chevauche\p{L}*|en même temps`)],
  ["fill_free_time", wholeWords(raw`tiempo libre|ratos? libres?|horas? libres?|huecos?|tempo livre|horas? (?:vagas?|livres?)|horário livre|temps libre|temps mort|(?:moments?|créneaux?|heures?) libres?|trous?`)],
  ["add_to_plan", wholeWords(raw`añád\p{L}+|agrég\p{L}+|inclú\p{L}+|ponl\p{L}+|poner|adicion\p{L}+|acrescent\p{L}+|coloc\p{L}+|ajout\p{L}+|rajout\p{L}+|mettre|mets`), PLAN],
  ["create_meetup_draft", wholeWords(raw`quedadas?|quedar|reunión|reunirnos|encuentro|juntarnos|encontro|nos encontrar|reunião|encontrar (?:a galera|o pessoal|meus amigos)|rencontre|(?:se|nous) retrouver|rendez-vous|réunir`)],
  ["find_nightlife", wholeWords(raw`vida nocturna|vida noturna|vie nocturne|bar|bares|bars|barzinho|copas|discotecas?|fiesta|tomar algo|clubs?|clubes?|baladas?|drinques?|boîtes?|boire un verre|cocktails?|cócteles|coquetéis|(?:salir|sair) (?:de noche|à noite)|faire la fête|où sortir|sortir (?:le soir|ce soir)`)],
  ["what_is_missing", wholeWords(raw`falta[mn]?|faltando|olvid\p{L}+|esquec\p{L}+|manque\p{L}*|oubli\p{L}+|reste à faire`)],
  ["plan_day", wholeWords(raw`plan|planes|planea\p{L}*|planific\p{L}+|organiz\p{L}+|itinerario|plano|planos|planej\p{L}+|roteiro|programme|programmer|planifi\p{L}+|organis\p{L}+|prépar\p{L}+|arma\p{L}*|monta\p{L}*`), DAY],
  ["plan_day", wholeWords(raw`qué (?:hacer|hacemos|hago|puedo hacer|podemos hacer|se puede hacer)|(?:a |)dónde (?:ir|vamos|voy)|adónde (?:ir|vamos|voy)|o que (?:fazer|faço|fazemos|posso fazer|podemos fazer|dá (?:para|pra) fazer|a gente faz)|a?onde (?:ir|vamos|vou)|(?:que|quoi) faire|(?:qu'est-ce qu')?on fait(?: quoi)?|où (?:aller|on va)|on va où`), DAY],
];

const JA_DAY = anywhere("今日|明日|明後日|今夜|今晩|週末|一日|1日|午前|午後|夜");
const JAPANESE_ROWS: readonly Row[] = [
  ["find_food", anywhere("食べ|ご飯|ごはん|グルメ|レストラン|食堂|食事|朝食|昼食|夕食|夜食|ランチ|ディナー|屋台|おいしい|美味しい|(?:お腹|おなか)(?:が)?(?:空|す|減|へ)")],
  ["fix_schedule_conflict", anywhere("重な|重複|かぶ(?:る|っ|り)|被(?:る|っ)|衝突|ダブ(?:る|っ|り)|バッティング")],
  ["fill_free_time", anywhere("空き時間|すき間|隙間|自由時間|(?:空い|あい|余っ)た時間|空いてい?る時間|暇な時間|時間(?:が|を)?(?:空|余|埋)")],
  ["add_to_plan", anywhere("追加|入れ|加え"), anywhere("予定|プラン|日程|旅程|旅行|計画")],
  ["create_meetup_draft", anywhere("集まり|集まる|集まろ|集合|待ち合わせ|会おう|会いた|ミートアップ|オフ会")],
  ["find_nightlife", anywhere("ナイトライフ|(?<![ァ-ヶー])バー(?![ァ-ヶー])|クラブ|飲み(?!物|水)|居酒屋|お酒|夜遊び|カクテル")],
  ["what_is_missing", anywhere("足りない|足りてい?ない|忘れ(?:物|て)|抜けて|漏れ|不足|他に(?:何|なに|必要)")],
  ["plan_day", anywhere("計画|プラン|予定|日程|スケジュール|旅程|コース"), JA_DAY],
  ["plan_day", anywhere("(?:何|なに)(?:を)?(?:し|す)|どこ(?:に|へ)?行|どう過ご"), JA_DAY],
];

const TH_DAY = anywhere("วันนี้|พรุ่งนี้|มะรืน|คืนนี้|เย็นนี้|หนึ่งวัน|1 ?วัน|ทั้งวัน|สุดสัปดาห์|เสาร์อาทิตย์");
const THAI_ROWS: readonly Row[] = [
  ["find_food", anywhere("กิน(?!เวลา)|อาหาร|หิว|มื้อ|ทานข้าว|ร้านอร่อย|ของอร่อย|คาเฟ่")],
  ["fix_schedule_conflict", anywhere("ชนกัน|ทับซ้อน|ซ้อนกัน|เวลาซ้อน|ตารางชน|ทับกัน|ซ้ำกัน")],
  ["fill_free_time", anywhere("เวลาว่าง|ช่วงว่าง|ช่วงที่ว่าง|เวลาที่ว่าง|เวลาเหลือ|ฆ่าเวลา")],
  ["add_to_plan", anywhere("เพิ่ม|ใส่|เอา"), anywhere("แผน|แพลน|ทริป|ตาราง|กำหนดการ")],
  ["create_meetup_draft", anywhere("นัดเจอ|นัดพบ|นัดเพื่อน|นัดกัน|รวมตัว|มีตติ้ง|เจอกัน|สังสรรค์|ชวนเพื่อน")],
  ["find_nightlife", anywhere("เที่ยวกลางคืน|กลางคืนที่ไหน|ผับ|บาร์(?!บี|โค้ด)|คลับ|ปาร์ตี้|ดื่ม(?!น้ำ)|ไนต์ไลฟ์|ไนท์ไลฟ์")],
  ["what_is_missing", anywhere("ขาดอะไร|ลืมอะไร|ยังขาด|อะไร(?:ที่)?(?:ยัง)?ขาด|ตกหล่น|ต้องมีอะไรอีก|ต้องเตรียมอะไรอีก")],
  ["plan_day", anywhere("แผน|แพลน|จัดตาราง|กำหนดการ|โปรแกรม"), TH_DAY],
  ["plan_day", anywhere("ทำอะไร|ไปไหน|เที่ยวไหน|ไปที่ไหน|ที่ไหนดี"), TH_DAY],
];

const answering = (rows: readonly Row[], question: string): TelegraphIntent | null =>
  rows.find(([, first, second]) => first.test(question) && (!second || second.test(question)))?.[0] ?? null;

/** Whether these languages are asked before the English words. "Restaurant bar" is in both, and an English question keeps the answer it always had. */
export const askedInMoreLanguages = (text: string): boolean => isRomance(text) || /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u.test(text);

/** Null when none of the five languages explains the question. `anyway`: also where a Vietnamese name stands in it, once Vietnamese itself does not explain it. */
export function intentInMoreLanguages(text: string, anyway = false): TelegraphIntent | null {
  return ((looksEnglish(text) && !isRomance(text)) || (!anyway && looksVietnamese(text)) ? null : answering(ROMANCE_ROWS, plainLatin(text)))
    ?? (/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text) ? answering(JAPANESE_ROWS, plainJapanese(text)) : null)
    ?? (/\p{Script=Thai}/u.test(text) ? answering(THAI_ROWS, plainThai(text)) : null);
}

/**
 * Whether an English word stands in the text. Inside a Spanish, Portuguese or French word it means nothing: "barato"
 * (cheap) has a bar in it, "remplir" no "fill". The endings of English count: "clubbing", "overlapping", "clashes".
 */
export const hasEnglishWord = (text: string): ((word: string) => boolean) => {
  const small = text.toLowerCase();
  return isRomance(text) ? (word) => new RegExp(`(?<!\\p{L})${word}(?:e?s|ed|ing|[bp](?:ed|ing))?(?!\\p{L})`, "u").test(small) : (word) => small.includes(word);
};
