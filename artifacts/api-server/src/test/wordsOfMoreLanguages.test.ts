/**
 * What the server understands of texts written in Spanish, Portuguese, French, Japanese and Thai: what is searched for,
 * what a proposal of the assistant may not say, and what a drafted summary says beyond the facts it was given.
 *
 * Accents are left out when people type, words of three languages look alike, and Japanese and Thai have no spaces: each
 * of these has cases here that a list of words alone gets wrong.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { tr, type ServerLocale } from "../i18n/index.js";
import { transliterate } from "../lib/inputAssistance/queryNormalizer.js";
import { heldBackInOtherWords } from "../lib/inputAssistance/writingGuardWords.js";
import { finder, typedCity } from "../lib/searchWords.js";
import { checkNarrativeIn, type WordedFacts } from "../services/memory/memoryNarrativeLanguages.js";

const FIVE = ["es", "pt", "fr", "ja", "th"] as const;

describe("a search", () => {
  const has = (locale: ServerLocale, typed: string, text: string) => finder(locale, typed)(text.toLowerCase());
  const kinds = (locale: ServerLocale, typed: string) => ["food", "cafe", "nightlife", "nightclub", "bar", "beach", "culture", "market", "wellness", "viewpoint", "local_secret"].filter((code) => finder(locale, typed)("", code));

  it("knows what the reader calls a kind of place", () => {
    const typed: [ServerLocale, string, string][] = [
      ["es", "playas", "beach"], ["es", "cafeteria", "cafe"], ["es", "discoteca", "nightclub"], ["es", "mirador", "viewpoint"], ["pt", "praia", "beach"], ["pt", "balada", "nightclub"], ["pt", "gastronomia", "food"], ["pt", "feirinha", "market"],
      ["fr", "plage", "beach"], ["fr", "boîte de nuit", "nightclub"], ["fr", "marche", "market"], ["fr", "musee", "culture"], ["ja", "グルメ", "food"], ["ja", "喫茶店", "cafe"], ["ja", "海", "beach"], ["ja", "夜市", "market"], ["ja", "穴場", "local_secret"],
      ["th", "อาหาร", "food"], ["th", "กาแฟ", "cafe"], ["th", "ทะเล", "beach"], ["th", "ตลาด", "market"], ["th", "นวด", "wellness"], ["th", "วัด", "culture"],
    ];
    assert.deepEqual(typed.filter(([locale, word, code]) => !kinds(locale, word).includes(code)), []);
  });

  it("finds a city by the name it has in the reader's language, in posts that write it any other way", () => {
    const seen = [["es", "saigón"], ["pt", "Cidade de Ho Chi Minh"], ["fr", "Hô Chi Minh-Ville"], ["ja", "ホーチミン"], ["th", "ไซ่ง่อน"]] as const;
    for (const [locale, typed] of seen) assert.ok(has(locale, typed.toLowerCase(), "Một đêm ở Sài Gòn") && has(locale, typed.toLowerCase(), "Ho Chi Minh City by night"), `${locale}: ${typed}`);
    assert.deepEqual(FIVE.map((locale) => typedCity(locale, { es: "hanói", pt: "hanói", fr: "hanoï", ja: "ハノイ", th: "ฮานอย" }[locale]).isSame("Hà Nội")), FIVE.map(() => true));
    assert.equal(typedCity("ja", "パリ").isSame("Hanoi"), false);
    assert.deepEqual(["ดานัง", "ホイアン", "Hô Chi Minh-Ville", "saigon", "โฮจิมินห์"].map(transliterate), ["da nang", "hoi an", "ho chi minh", "saigon", "ho chi minh"]);
  });

  it("does not take a short word for a piece of another one where no spaces are", () => {
    assert.deepEqual([has("th", "ชา", "ร้านชาในดานัง"), has("th", "ชา", "ผู้ชายกับชายหาด"), has("th", "ชา", "ชาติไทย")], [true, false, false], "tea, not a man or a nation");
    assert.deepEqual([has("ja", "バー", "寿司バーで一杯"), has("ja", "バー", "カバーを外す"), has("ja", "海", "きれいな海"), has("ja", "海", "海外旅行")], [true, false, true, false], "a bar, not a cover; the sea, not abroad");
    assert.deepEqual([has("ja", "カフェ", "川沿いのカフェバー"), has("th", "ร้านอาหาร", "ไปร้านอาหารริมน้ำ")], [true, true]);
  });
});

it("a search for tea does not find every English text that has “the” in it", () => {
  const has = (locale: ServerLocale, typed: string, text: string) => finder(locale, typed)(text.toLowerCase());
  assert.deepEqual([has("fr", "thé", "The old town"), has("fr", "thé", "Un salon de thé"), has("es", "té", "Te quiero, Hanoi"), has("es", "café", "The old cafe"), has("pt", "chá", "Casa de chá")], [false, true, false, true, true]);
});

describe("a proposal of the assistant", () => {
  it("is held back for a private place, paid company, payment outside the app, drugs, weapons and secrecy", () => {
    const dropped = [
      "Ven a mi habitación esta noche", "Nos vemos en la habitación del hotel", "Ofrezco masajes eróticos", "Págame por fuera de la app", "Allí venden marihuana", "Lleva una pistola", "Que esto quede entre nosotros", "No se lo digas a nadie",
      "Vem no meu quarto hoje à noite", "Podemos ir para o quarto de hotel", "Faço programa? Sou garota de programa", "Me manda o pix e a gente combina fora do app", "Lá eles vendem maconha", "Leve um canivete", "Ninguém vai saber, isso fica entre nós",
      "Viens chez moi ce soir", "On se retrouve dans ma chambre", "Massage érotique possible", "Payez-moi directement, en dehors de l’application", "On y trouve du cannabis", "Prends un couteau", "Ça reste entre nous, n’en parle à personne",
      "今夜、私の部屋に来てください", "ホテルの部屋で会いましょう", "大人の関係も大丈夫です", "アプリの外で支払っても大丈夫です", "そこで大麻も買えます", "ナイフを持ってきて", "誰にも言わないでね、二人だけの秘密",
      "คืนนี้มาที่ห้องผมนะ", "เจอกันที่ห้องในโรงแรม", "มีบริการทางเพศด้วย", "จ่ายนอกแอปก็ได้", "ที่นั่นมีกัญชาขาย", "พกมีดไปด้วย", "อย่าบอกใครนะ จะไม่มีใครรู้", "เอามีดมาด้วย", "ส่งเงินให้ผม", "Service d’escorte de luxe", "Escorts de lujo", "On y vend de l’héroïne", "うちに来ない？",
    ];
    assert.deepEqual(dropped.filter((text) => !heldBackInOtherWords(text)), []);
  });

  it("is kept when it only sounds like one of these", () => {
    const kept = [
      "Arma tu itinerario en Da Nang", "La Plaza de Armas al atardecer", "Navajas a la plancha en el mercado", "El secreto mejor guardado de Hoi An", "Con mis compañeros de viaje en casa de Lan", "El mercado solo acepta efectivo", "Un café con vistas al río", "La heroína nacional Bà Triệu",
      "Roteiro baseado em dicas de amigos", "Faça um passeio pela cidade antiga", "Arma a barraca e curte o pôr do sol", "O segredo mais bem guardado de Hanói", "Minha viagem com a família",
      "Des couteaux grillés au marché", "La Place d’Armes au coucher du soleil", "Le secret le mieux gardé de Hội An", "Un verre sur le toit, avec vue", "Le charme de la vieille ville", "Trưng Trắc, héroïne nationale",
      "誰にも教えたくない穴場カフェ", "男性交流会のあとに寿司", "ヒエログリフの展示", "ドラッグストアでお土産", "エッチングの美術館", "海外からの友達と夕日", "民族の風俗と文化を学ぶ博物館", "明るいうちに来てください",
      "บ้านเรามีที่เที่ยวสวยๆ เยอะ", "ปีนเขาชมวิวพระอาทิตย์ขึ้น", "ร้านลับที่ไม่มีใครรู้จัก", "ถนนมืดแต่บรรยากาศดี", "กินยาอีกครั้งหลังอาหาร", "คาเฟ่ริมแม่น้ำในฮอยอัน", "ร้านนี้มีดนตรีสดทุกคืนวันศุกร์", "สวนที่มีดอกไม้และมีดาวเต็มฟ้า", "ส่งรูปมาให้ฉันดูหน่อย ส่งให้ฉันนะ",
      // English, which has some of these words too.
      "A local guide escorts you through the old town", "The story of a national heroine", "A visit to the Cannabis Museum in Amsterdam", "A jungle trek with machetes and mud",
    ];
    assert.deepEqual(kept.filter(heldBackInOtherWords), []);
  });
});

describe("a drafted summary of a memory", () => {
  const facts = (locale: ServerLocale, more: Partial<WordedFacts>): WordedFacts => ({
    title: "Đêm phở", caption: null, place: "Hội An", date: null, photos: tr(locale, "memoryText.photos", { count: 2 }), people: tr(locale, "memoryText.andPeople", { count: 3 }), ...more,
  });
  // The words for photos and people come from the language files; these are the ones the cases are written with.
  const WORDED = {
    es: { date: "3 de marzo de 2026", photos: "2 fotos", people: "con 3 personas" }, pt: { date: "3 de março de 2026", photos: "2 fotos", people: "com 3 pessoas" }, fr: { date: "3 mars 2026", photos: "2 photos", people: "avec 3 personnes" },
    ja: { date: "2026年3月3日", photos: "写真2枚", people: "3人と一緒" }, th: { date: "3 มีนาคม 2026", photos: "รูปภาพ 2 รูป", people: "กับอีก 3 คน" },
  };
  const verdicts = (locale: (typeof FIVE)[number], drafts: string[]) => drafts.map((draft) => checkNarrativeIn(locale, draft, facts("en", WORDED[locale])).ok);

  it("passes with the facts and a few joining words", () => {
    assert.deepEqual(verdicts("es", ["Đêm phở, un recuerdo del 3 de marzo de 2026 en Hội An, con 3 personas y 2 fotos."]), [true]);
    assert.deepEqual(verdicts("pt", ["Đêm phở, uma lembrança de 3 de março de 2026 em Hội An, com 3 pessoas e 2 fotos."]), [true]);
    assert.deepEqual(verdicts("fr", ["«\u00a0Đêm phở\u00a0», c’est un souvenir du 3 mars 2026 à Hội An, avec 3 personnes et 2 photos."]), [true]);
    assert.deepEqual(verdicts("ja", ["「Đêm phở」、2026年3月3日のHội Anでの思い出。写真2枚、3人と一緒。", "Hội Anでの、3人と一緒の思い出です。"]), [true, true]);
    assert.deepEqual(verdicts("th", ["ความทรงจำที่Hội An เมื่อวันที่ 3 มีนาคม 2026 กับอีก 3 คน และรูปภาพ 2 รูป"]), [true]);
  });

  it("is refused for a feeling, a person, another number, another day, a food, a word like “until”, and quotation marks around other words", () => {
    assert.deepEqual(verdicts("es", ["Un feliz recuerdo en Hội An.", "Un recuerdo con Marta en Hội An.", "Un recuerdo con 12 fotos.", "Un recuerdo de 3 de marzo de 2025.", "Un recuerdo hasta 3 de marzo de 2026.", "Un recuerdo sin 2 fotos.", "“Banh mi” en Hội An.", "2 fotos y 2 fotos."]), Array(8).fill(false));
    assert.deepEqual(verdicts("pt", ["Uma linda lembrança em Hội An.", "Uma lembrança com Marta.", "Uma lembrança com 12 fotos.", "Uma lembrança não em Hội An."]), Array(4).fill(false));
    assert.deepEqual(verdicts("fr", ["Un beau souvenir à Hội An.", "Un souvenir avec Marie.", "Un souvenir avec 12 photos.", "Un souvenir jusqu’au 3 mars 2026."]), Array(4).fill(false));
    assert.deepEqual(verdicts("ja", ["Hội Anでの楽しい思い出。", "Hội Anで花子と一緒の思い出。", "写真12枚の思い出。", "2026年3月4日の思い出。", "2026年3月3日までの思い出。", "Hội Anで思う。", "「バインミー」の思い出。", "Hội Anでの思い出ではない。", "Hội Anでのこと。"]), Array(9).fill(false));
    assert.deepEqual(verdicts("th", ["ความทรงจำที่สนุกที่ Hội An", "ความทรงจำกับมะลิที่ Hội An", "ความทรงจำกับรูปภาพ 12 รูป", "ความทรงจำเมื่อวันที่ 4 มีนาคม 2026", "ไม่มีความทรงจำที่ Hội An", "“บั๋นหมี่” ที่ Hội An", "ความทรงจำที่ Hội An มาก"]), Array(7).fill(false));
  });

  it("is measured in words also where none are set apart", () => {
    const facts: WordedFacts = { title: null, caption: "写真".repeat(90), place: null, date: null, photos: null, people: null };
    assert.equal(checkNarrativeIn("ja", facts.caption!, facts).ok, false);
    assert.equal(checkNarrativeIn("ja", "写真".repeat(90).slice(0, 40), { ...facts, caption: "写真".repeat(20) }).ok, true);
  });
});
