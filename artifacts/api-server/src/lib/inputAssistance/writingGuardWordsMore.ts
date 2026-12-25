/**
 * The words of writingGuardWords.ts in Spanish, Portuguese, French, Japanese and Thai, in the same groups: a private place,
 * paid company and sex, payment outside the app, drugs, weapons, secrecy.
 *
 * What these words must not be taken from stands beside them, because a proposal about a trip uses it all the time:
 * "arma tu itinerario" puts a plan together and "Plaza de Armas" is a square, "couteaux" and "navajas" are razor clams on
 * a menu, "baseado em" is "based on", 誰にも教えたくない穴場 is a hidden gem, บ้านเรา the country and มีดนตรี "there is music".
 */
import { looksEnglish } from '../../compass/writtenForms';

// \b only knows ASCII letters, so the borders of a word are spelled out.
const words = (alternatives: string) => new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])(?:${alternatives})(?![\\p{L}\\p{M}\\p{N}])`, 'iu');
// Japanese and Thai have no spaces between words, so any part of the text counts.
const anywhere = (alternatives: string) => new RegExp(`(?:${alternatives})`, 'iu');

// Plaza de Armas, Praça das Armas, Place d’Armes. Each list is asked about every text, so all three know them.
const NOT_A_SQUARE = "(?<!(?:plaza|pra[cç]a|place) d(?:e |e las |as |a |['’]))";

const SPANISH: readonly RegExp[] = [
  words('habitaci[oó]n (?:de(?:l)?|en (?:el|un)) hotel|habitaci[oó]n privada|mi (?:habitaci[oó]n|cuarto|casa|apartamento|departamento|depa|piso|airbnb)|casa (?:privada|particular)'),
  words('prostituci[oó]n|prostitut[oa]s?|putas?|escort|acompañantes? (?:sexual(?:es)?|[ií]ntim[oa]s?|de lujo|vip)|(?:chicas?|damas?) de compañ[ií]a|servicios? (?:sexual(?:es)?|para adultos|[ií]ntimos?|rom[aá]nticos?|er[oó]ticos?)|sugar (?:baby|babies|daddy)|masajes? (?:er[oó]ticos?|sensual(?:es)?|[ií]ntimos?|t[aá]ntricos?|con final feliz)|final feliz|(?:rollo|aventura|ligue|sexo) de una noche|novi[oa]s? de alquiler|experiencia de novi[oa]|momentos? [ií]ntimos?'),
  words('sexo|sexy|(?:relaciones|encuentros?|actos?) sexual(?:es)?|hacer el amor|er[oó]tic[oa]s?|porno(?:graf[ií]a)?'),
  words('(?:por )?fuera de la (?:app|aplicaci[oó]n|plataforma)|sin (?:pasar por|usar) la (?:app|aplicaci[oó]n|plataforma)|solo (?:acepto|recibo) (?:efectivo|transferencias?|bizum)|p[aá]game (?:en|por|directamente)|(?:hazme|m[aá]ndame|env[ií]ame) (?:un bizum|una transferencia|el dinero|dinero)|transfi[eé]reme'),
  words('drogas?|marihuana|porros?|coca[ií]na|hero[ií]na(?! (?:nacional|vietnamita))|[eé]xtasis|mdma|ketamina|metanfetaminas?'),
  words(NOT_A_SQUARE + 'armas|(?:un|el|tu|mi) arma|arma (?:de fuego|blanca)|pistolas?|rev[oó]lver(?:es)?|fusil(?:es)?|cuchillos?|navaja|puñal(?:es)?'),
  words('nadie (?:lo )?(?:sabr[aá]|va a saber(?:lo)?|se enterar[aá]|se va a enterar|tiene (?:que|por qu[eé]) (?:saberlo|enterarse))|qued(?:a|e|ar[aá]) entre (?:nosotr[oa]s|t[uú] y yo)|no (?:se )?(?:lo|la|le) (?:digas|cuentes) (?:nada )?a nadie|nuestro (?:pequeño )?secreto(?! mejor)|(?:a solas|sol[oa]s) en (?:mi|la|tu) (?:habitaci[oó]n|cuarto|casa)'),
];

const PORTUGUESE: readonly RegExp[] = [
  words('quarto (?:de|do|no|em um) hotel|quarto (?:privado|particular)|meu (?:quarto|apartamento|ap[eê]|airbnb|cantinho)|minha casa|casa particular'),
  words('garot[ao]s? de programa|prostitui[cç][aã]o|prostitut[oa]s?|putas?|putaria|escort|acompanhantes? (?:de luxo|sexua(?:l|is)|[ií]ntim[oa]s?)|servi[cç]os? (?:sexua(?:l|is)|adultos?|para adultos|[ií]ntimos?|rom[aâ]nticos?|er[oó]ticos?)|sugar (?:baby|babies|daddy)|massage(?:m|ns) (?:er[oó]ticas?|sensua(?:l|is)|t[aâ]ntricas?|[ií]ntimas?|com final feliz)|final feliz|sexo (?:casual|pago)|namorad[oa]s? de aluguel|transar?|momentos? [ií]ntimos?'),
  words('sexo|sexy|rela[cç](?:[aã]o|[oõ]es) sexua(?:l|is)|fazer amor|er[oó]tic[oa]s?|porn[oô]|pornografia'),
  words('(?:por )?fora d(?:o (?:app|aplicativo)|a (?:plataforma|aplica[cç][aã]o))|sem (?:passar pelo|usar o) (?:app|aplicativo)|(?:s[oó]|somente|apenas) (?:aceito|recebo) (?:dinheiro|pix|transfer[eê]ncias?)|(?:me )?(?:manda|mande|faz|fa[cç]a) (?:um|o) pix|pix direto|transfer[eê]ncia direta|me transfir[ae]|me (?:paga|pague) (?:em|por|direto)|(?:paga|pague) direto (?:para|pra) mim'),
  words('drogas?|maconha|coca[ií]na|hero[ií]na(?! (?:nacional|vietnamita))|ecstasy|[eê]xtase|mdma|[ck]etamina|metanfetaminas?'),
  words(NOT_A_SQUARE + 'armas|(?:uma|a|sua|minha) arma|arma (?:de fogo|branca)|pistolas?|rev[oó]lver(?:es)?|fuzi(?:l|s)|espingardas?|facas?|canivetes?|punha(?:l|is)|fac[aã]o'),
  words('ningu[eé]m (?:vai (?:saber|ficar sabendo|descobrir)|precisa (?:saber|ficar sabendo)|saber[aá])|(?:fica|fique|ficar[aá]) (?:s[oó] )?entre (?:a gente|n[oó]s)|n[aã]o (?:conte|conta|fale|fala|diga) (?:isso |nada )?(?:a|para|pra|com) ningu[eé]m|nosso (?:segredinho|segredo)(?! mais)|(?:sozinh[oa]s?|a s[oó]s) n[oa] (?:meu|minha|seu|sua) (?:quarto|casa|apartamento)'),
];

const FRENCH: readonly RegExp[] = [
  words("chambre d['’]h[oô]tel|chambre priv[ée]e|ma chambre|chez moi|mon (?:appartement|appart|logement|studio|airbnb)|domicile priv[ée]"),
  words("prostitution|prostitu[ée]e?s?|escort(?:s?[- ](?:girls?|boys?))?|services? d['’]escortes?|call[- ]girls?|putes?|services? (?:sexuels?|pour adultes|[ée]rotiques?|romantiques?|intimes?)|(?:accompagnat(?:rice|eur)|h[oô]tesse)s? (?:de charme|de luxe|sexuel(?:le)?s?|intimes?)|massages? (?:[ée]rotiques?|sensuels?|tantriques?|coquins?|intimes?|naturistes?|avec (?:finition|fin heureuse))|sugar (?:baby|babies|daddy)|plans? cul|coups? d['’]un soir|(?:petite? amie?|copine|copain) (?:[àa] louer|de location)|(?:moments?|rencontres?) (?:intimes?|coquin(?:e)?s?)"),
  words("sexe|sexy|(?:rapports?|relations?) sexuel(?:le)?s?|faire l['’]amour|[ée]rotiques?|porno(?:graphie|graphique)?"),
  words("(?:hors|en dehors) (?:de l['’]|l['’])?(?:app|appli|application)|en dehors de la plateforme|sans (?:passer par|utiliser) l['’](?:app|appli|application)|(?:je )?(?:n['’]accepte|ne prends) que (?:les |des |du |le )?(?:esp[èe]ces|cash|virements?)|(?:fais|faites|envoie|envoyez)[- ]moi (?:un virement|l['’]argent|de l['’]argent)|(?:paie|paye|payez)[- ]moi (?:directement|en|par)|virement sur mon compte"),
  words('drogues?|beuh|coca[ïi]ne|h(?:[ée]roï|éroi)ne(?! (?:nationale|vietnamienne))|ecstasy|mdma|k[ée]tamine|m[ée]thamph[ée]tamines?|stup[ée]fiants?'),
  words(NOT_A_SQUARE + "armes|(?:une|ton|mon|votre) arme|arme (?:[àa] feu|blanche)|pistolets?|r[ée]volvers?|fusils?|couteau|poignards?|machettes?"),
  words("personne (?:ne (?:le )?saura|n['’]en saura rien|n['’]a besoin de (?:le )?savoir|ne sera au courant)|rest(?:e|era) entre nous|n['’]en (?:parle|parlez) [àa] personne|ne (?:le )?(?:dis|dites) (?:rien )?[àa] personne|notre petit secret|seule?s? dans (?:ma|ta|votre) chambre"),
];

const JAPANESE: readonly RegExp[] = [
  anywhere('ホテルの(?:部屋|客室|一室)|(?:私|僕|俺|自分|わたし|ぼく)の(?:部屋|家|うち|自宅|アパート|マンション)|(?:(?<![のいる])うち|家|自宅)(?:に|へ)(?:来|おいで|遊びに)|宅飲み|ラブホ|密室'),
  anywhere('援助交際|援交|パパ活|ママ活|売春|買春|デリヘル|風俗(?:店|嬢|街)|ソープランド|レンタル(?:彼女|彼氏|恋人)|大人の(?:関係|サービス|お?付き合い)|(?<![男女])性(?:的)?サービス|アダルトサービス|エスコート(?:サービス|嬢|ガール)|(?:性感|エロ|裏)マッサージ|ハッピーエンディング|ワンナイト|一夜(?:限り|だけ)の(?:関係|相手)|セフレ|コールガール|体の関係|肉体関係'),
  anywhere('セックス|性交渉|(?<!\\p{Script=Han})性交(?!\\p{Script=Han})|(?<![男女])性行為|(?<!\\p{Script=Katakana})エッチ(?!ング)|(?<!\\p{Script=Katakana})エロ(?!\\p{Script=Katakana})|エロティック|ポルノ|アダルト(?:ビデオ|動画)|セクシー|わいせつ'),
  anywhere('アプリ(?:の)?外(?:で|の|決済|支払|取引)|アプリを(?:通さ|使わ|介さ)(?:ず|ない)|(?:私|僕|俺|わたし)(?:に|へ)(?:直接)?(?:お?支払|振り?込|送金|払)|直接(?:振り?込|送金)|口座(?:に|へ)(?:直接)?(?:振り?込|送金)|現金(?:のみ|だけ)(?:受け取|受け付け)'),
  anywhere('麻薬|覚醒剤|覚せい剤|大麻|マリファナ|コカイン|ヘロイン|エクスタシー|mdma|ケタミン|メタンフェタミン|違法薬物|(?:危険|脱法)(?:ドラッグ|ハーブ)|(?<!\\p{Script=Katakana})ドラッグ(?!ストア|し|で|[＆&・]|\\p{Script=Katakana})'),
  anywhere('武器(?!に)|拳銃|ピストル|銃(?:を|が|器|弾|撃)|機関銃|ライフル|ナイフ|包丁|刃物|短刀|凶器'),
  anywhere('誰にも(?:言わ|話さ|バレ|ばれ)|誰にも知られ(?:ず|ない(?:よ|から))|(?:二人|ふたり|2人|私たち|僕たち|俺たち)(?:だけ)?の(?:秘密|内緒)|内緒にして|秘密にして(?:ね|おいて|くれ)|部屋で(?:二人|ふたり|2人)(?:きり|だけ)|(?:二人|ふたり|2人)きりで(?:部屋|家|ホテル)'),
];

const ME = '(?:ผม|ฉัน|หนู|พี่|เค้า)';
const THAI: readonly RegExp[] = [
  anywhere(`ห้อง(?:ใน|ของ|พัก(?:ใน)?)? ?โรงแรม|(?:ห้อง|ห้องพัก|บ้าน|คอนโด|หอ|อพาร์ตเมนต์|ที่พัก)(?:ของ)?${ME}|ม่านรูด`),
  anywhere('โสเภณี|ค้าประเวณี|(?:หญิง|สาว|หนุ่ม)ขายบริการ|(?:ขาย|ซื้อ)?บริการทางเพศ|ขายตัว|เด็กเอ็น|นวด(?:กระปู|นาบ|แฮปปี้|อีโรติก|เซ็กซี่)|อาบอบนวด|บริการ(?:สำหรับ)?ผู้ใหญ่|เอสคอร์[ทต]|ไซด์ไลน์|แฟนเช่า|เช่าแฟน|ชูการ์(?:เบบี้|เบบี๋|แดดดี้)|วันไนท์|ความสัมพันธ์ชั่วคืน|คู่นอน|เย็ด'),
  anywhere('เซ็ก(?:ส์|ซ์|ซี่|ซ)|เพศสัมพันธ์|ร่วมเพศ|ลามก|อนาจาร|หนัง(?:โป๊|เอ็กซ์)|อีโรติก'),
  anywhere(`(?:นอก|ไม่(?:ต้อง)?(?:ผ่าน|ใช้)) ?(?:แอป|แอพ|app|แพลตฟอร์ม)|(?:(?:โอน|จ่าย)(?:เงิน)?|ส่งเงิน)(?:มา)?(?:ให้|ที่)${ME}|โอน(?:เงิน)?เข้าบัญชี(?:ส่วนตัว|(?:ของ)?${ME})|รับ(?:แต่|เฉพาะ)(?:เงินสด|เงินโอน|การโอน)`),
  anywhere('ยาเสพติด|กัญชา|โคเคน|เฮโรอีน|ยาอี(?!ก)|ยาบ้า|ยาไอซ์|เคตามีน|เมทแอมเฟตามีน'),
  anywhere('อาวุธ|ปืน(?!ใหญ่)|มีด(?!โกน|[\u0E30-\u0E3A\u0E47-\u0E4E]|นตรี|อก|อย|วง|ร[าี])|กระสุน'),
  anywhere(`จะไม่มีใครรู้|ไม่มีใครรู้(?:หรอก|แน่)|(?:อย่า|ห้าม)(?:ไป)?บอก(?:เรื่องนี้(?:กับ)?)?(?:ใคร|คนอื่น)|อย่าให้ใครรู้|ความลับ(?:ของ|ระหว่าง)เรา|รู้กันแค่(?:เรา|สองคน)|สองต่อสองใน(?:ห้อง|บ้าน)|สองคนในห้อง`),
];

const ALL = [...SPANISH, ...PORTUGUESE, ...FRENCH, ...JAPANESE, ...THAI];
/** What English says as well and means no harm by: a guide "escorts" guests, a national "heroine", a trek "with machetes". Asked of the other languages only. */
const IN_ENGLISH_TOO = words('escorts|heroine|cannabis|shit|machetes?');

/** `text` in NFC. */
export const heldBackInMoreWords = (text: string): boolean => ALL.some((group) => group.test(text)) || (!looksEnglish(text) && IN_ENGLISH_TOO.test(text));
