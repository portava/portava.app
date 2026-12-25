/**
 * The words of pasteExtraction.ts in Portuguese and French, and what Spanish, Japanese and Thai needed beside the words
 * already there: how a pasted booking of Spain, Mexico, Brazil, France, Japan or Thailand names its hotel, its guests, its
 * references, cards and phones. A value behind one of these labels belongs to a person and is never looked up.
 *
 * Each entry is a part of a regular expression: `latin` parts are bounded by pasteExtraction.ts, the others are looked for
 * anywhere. Accents are optional, because people and booking systems leave them out.
 */

/** Not a person's: "Nome do hotel", "Nom de l'hôtel". */
const PROPERTY = "(?:hot[eé]l|hotel|h[oô]tel|hostal|hostel|pousada|hospedagem|acomoda[cç][aã]o|alojamiento|establecimiento|estabelecimento|[eé]tablissement|h[eé]bergement|logement|auberge|propriedade|propri[eé]t[eé]|resort)";
const NOT_PROPERTY = `(?!(?:l['’])?${PROPERTY}(?![\\p{L}\\p{N}]))`;

export const FLIGHT_MORE = {
  latin: "vols?(?=\\s*(?:n[o°º.]|:|[a-z][a-z0-9]\\s?\\d))|embarquement|billet électronique|num[eé]ro de vol|porte d['’]embarquement|si[eè]ge|voos?|bilhete eletr[oô]nico|port[aã]o de embarque|assento|bagagem|tarjeta de embarque|asiento|equipaje",
  anywhere: "搭乗券|出発便|到着便|บอร์ดดิ้ง|หมายเลขเที่ยวบิน",
  /** What stands in front of a flight number. */
  flight: "vols?|voos?|vuelos?",
};
export const CHECK_IN_MORE = { latin: "arriv[eé]e(?=\\s*[:#])|chegada(?=\\s*[:#])|entrada(?=\\s*[:#])", anywhere: "ご?到着日|ご?宿泊日|วันเข้าพัก|วันที่เข้าพัก" };
export const CHECK_OUT_MORE = { latin: "d[eé]part(?=\\s*[:#])|sa[ií]da(?=\\s*[:#])", anywhere: "ご?出発日|วันออก(?=\\s*[:#])|วันที่ออก" };
export const STAY_MORE = { latin: "\\d+\\s*nuits?|nuit[eé]es?|type de chambre|voyageurs?(?=\\s*[:#])|\\d+\\s*noites?|\\d+\\s*di[aá]rias?|tipo de quarto|h[oó]spedes?(?=\\s*[:#])", anywhere: "\\d+\\s*名様|大人\\s*\\d+|お部屋|จำนวนผู้เข้าพัก|จำนวนคืน" };
export const PLAIN_MORE = { latin: "itin[eé]raire|itiner[aá]rio|roteiro|confirm[eé]e?s?", anywhere: "予約確定|確定済|ยืนยันแล้ว" };

export const PROPERTY_LABEL_MORE = [
  `(?:nome|nombre) d[aeo]l? ${PROPERTY}`, `nom d(?:e l['’]|u |e la )${PROPERTY}`, `h[oô]tel`, "hospedagem", "pousada", "hostal", "acomoda[cç][aã]o", "propriedade", "estabelecimento", "h[eé]bergement", "[eé]tablissement", "logement", "auberge", "maison d['’]h[oô]tes",
  "ご?宿泊先名?", "お?宿名?", "旅館名?", "สถานที่พัก", "โฮสเทล", "รีสอร์ท",
];
export const ADDRESS_LABEL_MORE = "endere[cç]o|domicilio|ご?住所";

export const CARD_END_MORE = {
  latin: "(?:que )?termina(?:da|do)? (?:em|en|par)|terminaci[oó]n|com final|final|se terminant (?:par|en)|finissant par|termin[eé]e? par",
  anywhere: "下4けた|下四桁|ลงท้าย|4 ?ตัวท้าย|สี่ตัวท้าย",
};
export const CARD_MORE = { latin: "cart[aã]o|carte(?: bancaire| bleue)?|cb|elo|hipercard", anywhere: "クレジット" };

/** Numbers in the groups people write them in there, where digits alone do not give them away. */
export const NUMBER_SHAPES: readonly string[] = [
  String.raw`(?<![\d.])0\d(?:\.\d{2}){4}(?![\d.])`, // France, "06.12.34.56.78"
  String.raw`(?<![\d.])[679]\d{2}\.\d{3}\.\d{3}(?![\d.]|\s?(?:đ|₫|vnd|€|\$|dong|cop))`, // Spain, "612.345.678"
  String.raw`(?<![\d.])\d{2}\.\d{4}\.\d{4}(?![\d.])`, // Mexico, "55.1234.5678"
  String.raw`\(\d{2}\)\s?9?\d{4}[ .-]\d{4}(?!\d)`, // Brazil, "(11) 91234-5678"
  String.raw`(?<!\d)0\d{1,3}\(\d{1,4}\)\d{3,4}(?!\d)`, // Japan, "03(1234)5678"
  String.raw`(?<![\d.])0\d\.\d{3}\.\d{4}(?![\d.])`, // Thailand, "02.123.4567"
  String.raw`(?<![\d.])\d{1,2}\.\d{3}\.\d{3}-[\da-z](?![\p{L}\d]|[.,]\d)|(?<![\p{L}\p{N}])(?:dni|rut|rg|c[eé]dula)\s*(?:n[.º°o]+)?\s*[:#]?\s*\d{1,2}\.\d{3}\.\d{3}(?!\d)`, String.raw`(?<!\d)\d{3}\.\d{3}\.\d{3}-\d{2}(?!\d)|(?<!\d)\d{2}\.\d{3}\.\d{3}/\d{4}-\d{2}(?!\d)`, // "12.345.678-9" and "DNI 12.345.678", the identity cards of Brazil, Chile, Argentina and Spain; Brazil's tax numbers of a person and a firm
];
export const PHONE_LABEL_MORE = { latin: "t[eé]l[eé]phone|t[eé]l|portable|gsm|telefone|celular|fone|whats\\s?app|zap", anywhere: "電話番号|携帯番号|携帯電話|ケータイ|เบอร์(?:โทรศัพท์|โทร|มือถือ)?|โทรศัพท์|มือถือ" };

export const REFERENCE_LABEL_MORE = [
  "(?:n[uú]mero|n[.º°o]+|c[oó]digo|referencia|refer[eê]ncia|ref\\.?)\\s+(?:de\\s+|da\\s+)?(?:la\\s+)?(?:reserva|confirmaci[oó]n|confirma[cç][aã]o)", "reserva\\s+n[.º°o]+",
  "(?:num[eé]ro|n[.º°o]+|code|r[eé]f(?:[eé]rence)?\\.?)\\s+(?:de\\s+)?(?:la\\s+)?(?:r[eé]servation|confirmation|dossier)", "r[eé]servation\\s+n[.º°o]+", "dossier",
  "(?:ご)?予約(?:コード|id|no\\.?)", "確認コード", "(?:お問い合わせ|受付|申込|整理)番号", "(?:หมายเลข|เลขที่|รหัส)(?:การ)?(?:จอง|ยืนยัน)(?:การจอง)?", "(?:cpf|cnpj|rg|rut|dni|nie|curp|rfc|nif|pasaporte|passaporte|passeport)(?:\\s+n[.º°o]+)?", "(?:マイナンバー|旅券番号|パスポート番号|เลขบัตรประชาชน|เลขประจำตัวประชาชน|หมายเลขหนังสือเดินทาง|เลขพาสปอร์ต)",
].join("|");

const JA_PERSON = "(?:ご)?(?:宿泊|予約|代表|搭乗|利用|旅行|申込|お申込|申し込み|参加|同行|同伴|同乗|受取|受け取り|契約|購入|会員)(?:者|人|客)";
const TH_PERSON = "(?:ผู้(?:เข้าพัก|จอง|โดยสาร|ติดต่อ|เดินทาง|ร่วมเดินทาง|รับ|สมัคร|ถือบัตร|ซื้อ|เข้าร่วม)|แขก|ลูกค้า|สมาชิก|นักท่องเที่ยว|นักเดินทาง)";
/** The label of a person, whatever stands behind its colon. */
export const NAME_LABEL_MORE: readonly string[] = [
  // Spanish
  "(?:primer\\s+|segundo\\s+)?(?:nombres?|apellidos?)(?:\\s+y\\s+apellidos?|\\s+completo|\\s+de\\s+contacto)?", "hu[eé]sped(?:es)?(?:\\s+(?:principal(?:es)?|adicional(?:es)?))?", "titular(?:\\s+(?:de\\s+la\\s+(?:reserva|tarjeta)|principal))?", "(?:persona\\s+de\\s+)?contacto(?:\\s+de\\s+emergencia)?", "acompa[nñ]antes?", "destinatari[oa]", "solicitante", "invitad[oa]s?", "asistentes?", "conductora?", "(?:reservado\\s+)?a\\s+nombre\\s+de", "fecha\\s+de\\s+nac(?:imiento|\\.)?",
  // Portuguese
  "nome(?:\\s+(?:completo|e\\s+sobrenome|de\\s+contato))?", `nome\\s+d[aeo]s?\\s+${NOT_PROPERTY}\\p{L}+`, "sobrenome", "h[oó]spedes?(?:\\s+(?:principal|principais|adicionais))?", "titular\\s+d[ao]\\s+(?:cart[aã]o|reserva)", "viajantes?", "passageir[oa]s?", "anfitri[aã]o?", "acompanhantes?", "(?:pessoa\\s+de\\s+)?contato(?:\\s+de\\s+emerg[eê]ncia)?", "respons[aá]vel", "convidad[oa]s?", "destinat[aá]rio", "em\\s+nome\\s+de", "(?:data\\s+de\\s+)?nascimento",
  // French
  "nom(?:\\s+(?:complet|de\\s+famille|et\\s+pr[eé]noms?))?", `nom\\s+de\\s+(?:l['’]|la\\s+)${NOT_PROPERTY}\\p{L}+`, "pr[eé]noms?(?:\\s+et\\s+noms?)?", "voyageurs?(?:\\s+principa(?:l|ux))?", "client(?:e|s|es)?(?:\\s+principal)?", "passag(?:er|ers|[eè]re|[eè]res)", "titulaire(?:\\s+de\\s+la\\s+(?:carte|r[eé]servation))?", "h[oô]tes?", "invit[eé]e?s?", "accompagn(?:ateur|atrice|ant|ante)s?", "contact\\s+d['’]urgence", "personne\\s+(?:[aà]\\s+contacter|de\\s+contact)", "destinataire", "demandeur", "r[eé]serv[eé]e?\\s+par", "au\\s+nom\\s+de", "date\\s+de\\s+naissance", "n[eé]e?\\s+le",
  // Japanese
  `${JA_PERSON}(?:様)?(?:の)?(?:名|氏名|お?名前|情報)?`, "(?:代表者?|ご?本人|お客(?:様|さま|さん)|ゲスト|ホスト|担当者?|幹事|受取人|名義人|保護者)(?:の)?(?:名|氏名|お?名前|情報)?", "ご?(?:氏名|芳名|名前|姓名)(?:様)?", "姓", "名", "(?:お?名前|氏名)?\\s*\\(?(?:フリガナ|ふりがな|カナ|かな|ローマ字)\\)?", "(?:緊急)?(?:ご)?連絡先(?:氏名)?", "(?:カード)?名義人?", "誕生日",
  // Thai
  `ชื่อ(?:จริง|เต็ม|${TH_PERSON})?(?:\\s*[-/และ ]*\\s*(?:นาม)?สกุล)?`, `(?:นาม)?สกุล`, `${TH_PERSON}(?:หลัก|ร่วม)?`, "(?:ชื่อ)?เจ้าของบัตร|ชื่อบนบัตร", "(?:ผู้)?ติดต่อ(?:ฉุกเฉิน)?", "โฮสต์|เจ้าบ้าน", "วัน(?:เดือนปี)?เกิด",
];
/** The same without any colon: "同行者 山田花子", "ผู้จอง สมชาย". */
export const BARE_NAME_LABEL_MORE = `${JA_PERSON}(?:名|氏名)?|ご?芳名|フリガナ|(?:นาม)?สกุล|ผู้จอง|ชื่อ-?นามสกุล|(?:n[eé]e?\\s+le|nacid[oa]\\s+el|nascid[oa]\\s+em|(?:fecha|data|date)\\s+de\\s+(?:nacimiento|nascimento|naissance))(?=\\s+\\d)`;
/** A line that is nothing but a person: "山田太郎 様", "เรียน คุณสมชาย", "Estimada Ana:", "Bonjour Marie,". A place has no such address. */
export const ADDRESSED_PERSON = "[^\\s:、。]{1,12}(?: [^\\s:、。]{1,12})?\\s?(?:様|さま|殿)[、,。]?$|(?:เรียน|ถึง|สวัสดี(?:ครับ|ค่ะ|คะ)?)\\s*คุณ|(?:estimad[oa]s?|querid[oa]s?|hola|prezad[oa]s?|car[oa]s?|ol[aá]|cher|ch[eè]re|bonjour|bonsoir)(?:,)?\\s+[^,:!]{2,40}\\s?[,:]$";

/** A person's label inside a line, with its colon, and those that need none. */
export const INNER_NAME_MORE = {
  latin: "h[oó]spedes?|nomes?|passageir[oa]s?|pasajer[oa]s?|viajantes?|viajer[oa]s?|voyageurs?|nom|pr[eé]noms?|titular|titulaire|sobrenome|apellidos?|passag(?:er|[eè]re)s?|client[e]?s?|contacto|contato",
  anywhere: `(?<!(?:ホテル|施設|宿))(?:${JA_PERSON}(?:名|氏名)?|お?名前|フリガナ)\\s*[:#]|(?:ผู้เข้าพัก|ผู้จอง|ผู้โดยสาร|ผู้ติดต่อ|นามสกุล)\\s*[:#]|\\s(?:${JA_PERSON}(?:名|氏名)?|ผู้เข้าพัก|ผู้จอง|ชื่อผู้จอง|ผู้โดยสาร)\\s+\\S|\\s[^\\s:]{1,10}\\s?様|(?<!\\p{L})(?:a nombre|em nome) de\\s+\\p{L}|(?<![\\p{L}\\p{N}])(?:hu[eé]sped|h[oó]spede|titulaire|passageir[oa]|pasajer[oa])\\s+(?!(?:de|do|da|du)(?!\\p{L}))\\p{L}`,
};
/** Where the name of a hotel ends on a line that goes on. */
export const VALUE_STOP_MORE = [
  "(?<![\\p{L}\\p{N}])(?:hu[eé]sped|h[oó]spede|titulaire|titular|nome|nom|voyageurs?|passageir[oa]|pasajer[oa]|client[e]?|contacto|contato)\\s*[:#]", "(?<![\\p{L}\\p{N}])(?:hu[eé]sped|h[oó]spede|titulaire|passageir[oa]|pasajer[oa])(?=\\s|$)",
  "(?<![\\p{L}\\p{N}])(?:tarjeta|cart[aã]o|pagad[oa]|pago|pay[eé]e?|confirmad[oa]|confirm[eé]e?|mme|mlle|señora?|senhora?)(?![\\p{L}\\p{N}])",
  `\\s(?:${JA_PERSON}|お?名前|フリガナ|ผู้เข้าพัก|ผู้จอง|ชื่อผู้จอง|ผู้โดยสาร)(?:名|氏名)?(?=[\\s:]|$)`, "\\s(?=\\S{1,10}\\s?様)", "\\s(?:คุณ|นางสาว|นาย|นาง)\\s?(?=[ก-ฮเ-ไ])",
].join("|");

/** ONE of these makes a paste a booking. "Reserva" alone is also a nature reserve, so it needs more beside it. */
export const BOOKING_KEYWORD_MORE = {
  latin: "r[eé]servations?|votre s[eé]jour|(?:tu|su|sua|tua|vossa) (?:reserva|estancia|estadia|hospedagem|alojamiento)|reserva (?:feita|confirmada|efetuada|realizada|a nombre de|em nome de)|(?:hemos|has) (?:confirmado|reservado)|est[aá] confirmad[oa]|est confirm[eé]e?|(?:n[uú]mero|c[oó]digo|n[.º°o]+) da reserva|confirma[cç][aã]o",
  anywhere: "ご宿泊(?:日|内容|確定)|お申し込み(?:内容|完了|ありがとう)|(?:ยืนยัน|รหัส)การจอง|จอง(?:สำเร็จ|เรียบร้อย|ที่พัก|โรงแรม)(?:แล้ว)?",
};
