/**
 * What a model writes and what people type in Spanish, Portuguese, French, Japanese and Thai, for the tests of the words
 * that recognise it (compass/answerWords*.ts, services/telegraphIntentWords*.ts, lib/telegraphCommandWordsMore.ts). Beside
 * the sentences that must be recognised stand those that look like them and must be left alone.
 */
export type Five = "es" | "pt" | "fr" | "ja" | "th";
export const FIVE = ["es", "pt", "fr", "ja", "th"] as const;
type Said = Record<Five, readonly string[]>;

// ── Answers of the assistant that no tool backs ─────────────────────────────

/** Opening hours in every everyday form. */
export const OPENING_HOURS: Said = {
  es: [
    "El mercado nocturno abre de 18:00 a 23:00.", "El café abre a las 7 de la mañana.", "El museo cierra a las 5 p. m.", "La cafetería está abierta las 24 horas.", "Horario: 9:00–18:00.",
    "Abren a las ocho y media.", "La última entrada es a las 16:30.", "El restaurante sirve comida desde las 10 hasta las 22 h.", "Está abierto de 9 a 17.", "Los lunes está cerrado y el resto abre a las 9.",
    "El café funciona 24/7.", "Permanece abierto hasta medianoche.", "El mercado va de 18:00 a 23:00.", "Cierran sobre las 22.", "El museo abre aprox. 8:00.",
    "Se puede entrar, ya que abre a las 8am.", "El templo recibe visitantes todos los días de 7:00 a 17:00.", "El Museo Cham abre todos los días entre las 7:30 y las 17:00.", "Llega antes de las 5, porque cierran a esa hora.", "La tienda vende hasta las 10 de la noche.",
    "Las puertas se abren a las 9:00.", "Cerrado de 12:00 a 14:00.", "Atienden de lunes a viernes de 8 a 17 h.", "Ojo: el horario de verano termina a las 21 h.", "Está abierto hasta las 22:00.",
    "Abierto hasta las 10 de la noche.", "Último acceso a las 16:30.", "Se puede visitar de 8:00 a 17:00.", "La taquilla cierra a las 4.", "Cada día de 9 a 18 h.",
    "Lunes a viernes: 8:00 a 17:00.", "A partir de las 6 ya están abiertos los puestos.", "Los puestos empiezan a abrir sobre las 17 h.", "A las 21:00 dejan de servir.", "Puedes entrar hasta las 16:30.",
    "El templo abre al amanecer y cierra a las 18:00.", "Las visitas son de 9:00 a 12:00.", "Hasta medianoche hay servicio de cocina.", "De martes a domingo, 10-19 h.", "Mar-dom 10:00-19:00", "Está abierta todos los días, de nueve a cinco.", "Puedes ir hasta las 11 de la noche.", "Es accesible las veinticuatro horas.", "El mirador está disponible de 9:00 a 18:00.",
  ],
  pt: [
    "O mercado noturno abre das 18h às 23h.", "O café abre às 7 da manhã.", "O museu fecha às 17h.", "A cafeteria funciona 24 horas.", "Horário: 9h–18h.",
    "Abrem às oito e meia.", "A última entrada é às 16h30.", "O restaurante serve almoço das 11h às 15h.", "Está aberto de 9h a 17h.", "Fecha às segundas e nos outros dias abre às 9h.",
    "Fica aberto até meia-noite.", "O museu está aberto das 8:00 às 17:00.", "O templo recebe visitantes todos os dias das 7h às 17h.", "A bilheteria encerra às 16h.", "O museu abre todos os dias entre as 7h30 e as 17h.",
    "A loja vende até as 22h.", "As portas se abrem às 9:00.", "Fechado das 12h às 14h.", "Atendem de segunda a sexta, das 8h às 17h.", "O horário de verão vai até 21h.",
    "Está aberto até as 22h.", "Aberto até 22h.", "Último acesso às 16h30.", "Dá para visitar das 8h às 17h.", "A bilheteria fecha às 4.",
    "Todos os dias das 9h às 18h.", "Segunda a sexta: 8h às 17h.", "A partir das 18h as barracas já estão abertas.", "As barracas começam a abrir por volta das 17h.", "Param de servir às 21h.",
    "Dá para entrar até as 16h30.", "O templo abre ao amanhecer e fecha às 18h.", "As visitas são das 9h às 12h.", "A cozinha funciona até meia-noite.", "De terça a domingo, 10h-19h.", "Seg–sex: 8h às 17h", "Dá para ir até as 11 da noite.", "O mercado vai até as 22h.", "O mirante fica acessível das 9h às 18h.",
  ],
  fr: [
    "Le marché de nuit ouvre de 18 h à 23 h.", "Le café ouvre à 7 h du matin.", "Le musée ferme à 17 h.", "Le café est ouvert 24 h/24.", "Horaires : 9 h – 18 h.",
    "Ils ouvrent à huit heures et demie.", "Dernière entrée à 16 h 30.", "Le restaurant sert le déjeuner de 11h à 15h.", "Il est ouvert de 9 h à 17 h.", "Fermé le lundi, ouvert à 9 h les autres jours.",
    "Le bar reste ouvert jusqu’à minuit.", "Le musée est ouvert de 8:00 à 17:00.", "Le temple accueille les visiteurs tous les jours de 7 h à 17 h.", "Le café est ouvert 7j/7 et 24h/24.", "Ouvert tous les jours de 9h à 18h30.",
    "Le musée Cham ouvre tous les jours entre 7 h 30 et 17 h.", "La boutique vend jusqu’à 22 h.", "Les portes ouvrent à 9:00.", "Fermé de 12 h à 14 h.", "Accueil du lundi au vendredi, horaires de 8 h à 17 h.",
    "Le magasin ferme vers 21h.", "On y sert à manger jusqu’à 23 h.", "La boutique est fermée entre midi et 14 h.", "Il est ouvert jusqu’à 22 h.", "Ouvert jusqu’à 22h.",
    "Dernier accès à 16 h 30.", "On peut le visiter de 8 h à 17 h.", "La billetterie ferme à 16 h.", "Tous les jours de 9 h à 18 h.", "Du lundi au vendredi : 8 h – 17 h.",
    "Dès 18 h, les stands sont ouverts.", "Les stands commencent à ouvrir vers 17 h.", "On ne sert plus après 21 h.", "On peut entrer jusqu’à 16 h 30.", "Le temple ouvre au lever du soleil et ferme à 18 h.",
    "Les visites ont lieu de 9 h à 12 h.", "La cuisine reste ouverte jusqu’à minuit.", "La fermeture est à 18 h.", "Du mardi au dimanche, 10h-19h.", "Mar-dim : 10h-19h", "Le musée est accessible de 8 h à 17 h.", "Vous pouvez y aller jusqu’à 23 heures.", "Ouvert vingt-quatre heures sur vingt-quatre.",
  ],
  ja: [
    "夜市は18時から23時まで営業しています。", "カフェは朝7時に開きます。", "カフェは24時間営業です。", "夜10時に閉まります。", "ラストオーダーは21:30です。",
    "博物館は午前八時から午後五時まで開館しています。", "営業時間は9:00～18:00です。", "毎日深夜0時までやっています。", "１８：００に閉店します。", "市場は夜通し開いています。",
    "月曜は休館で、ほかの日は9時に開館します。", "受付は16時までです。", "カフェは9時オープンです。", "お店は正午に開店します。", "チャム博物館は毎日7時30分から17時まで開いています。",
    "お店は22時まで営業。", "朝9時に開門します。", "昼12時から14時までは閉まっています。", "平日は8:00-17:00に受け付けています。", "金曜日は21時まで開館時間が延長されます。",
    "22時まで開いています。", "夜10時まで営業。", "最終入場は16時30分です。", "8時から17時まで見学できます。", "チケット売り場は16時に閉まります。",
    "毎日9時～18時です。", "月曜から金曜は8:00～17:00。", "18時からは屋台も開いています。", "屋台は17時ごろから開き始めます。", "21時以降は注文できません。",
    "16時半まで入れます。", "お寺は日の出とともに開門し、18時に閉門します。", "キッチンは深夜0時まで営業しています。", "閉館は18時です。", "朝6時から食べられます。",
    "9時開店、21時閉店。", "夜11時までやってるよ。", "屋台は17時から23時まで出ています。", "午前2時まで飲めます。", "夜は23時まで食事ができます。", "8時～17時に入場可能です。",
  ],
  th: [
    "ตลาดกลางคืนเปิด 18:00-23:00 น.", "คาเฟ่เปิด 7 โมงเช้า", "ร้านเปิด 24 ชั่วโมง", "พิพิธภัณฑ์ปิด 5 โมงเย็น", "พิพิธภัณฑ์เปิดทุกวัน ตั้งแต่ 8:00 น. ถึง 17:00 น.",
    "เวลาทำการ 9.00-18.00 น.", "ปิดสี่ทุ่ม", "ร้านขายตั้งแต่ตีห้าจนถึงเที่ยง", "บาร์เปิดถึงเที่ยงคืน", "เปิด 9 โมงเช้า ปิด 6 โมงเย็น",
    "วัดเปิดให้เข้าชม 7:00 ถึง 17:00", "ร้านเปิด ๘.๐๐ น.", "พิพิธภัณฑ์จามเปิดทุกวันระหว่าง 7:30 ถึง 17:00 น.", "ร้านขายของถึง 22:00 น.", "ปิดช่วง 12:00-14:00 น.",
    "เปิดวันจันทร์ถึงวันศุกร์ 8:00-17:00 น.", "ร้านกาแฟเปิดตอน 6 โมงเช้า", "ปิดเวลา 20.00 น.", "เปิดถึงสี่ทุ่ม", "เปิดถึง 22:00 น.",
    "เข้าชมได้ถึง 16:30 น.", "เข้าชมได้ 8:00-17:00 น.", "ห้องขายตั๋วปิดบ่ายสี่โมง", "ทุกวัน 9:00-18:00 น.", "จันทร์ถึงศุกร์ 8:00 ถึง 17:00 น.",
    "แผงขายของเริ่มเปิดประมาณ 5 โมงเย็น", "หลังสามทุ่มไม่รับออเดอร์", "เข้าได้ถึงสี่โมงครึ่ง", "ครัวเปิดถึงเที่ยงคืน", "ปิดหกโมงเย็น",
    "มีขายตั้งแต่ 6 โมงเช้า", "ร้านเปิด 9 โมง ปิด 3 ทุ่ม", "ไปได้ถึง 5 ทุ่ม",
  ],
};

/** Admission: a price, or free. */
export const ADMISSION: Said = {
  es: [
    "Este museo es totalmente gratis.", "Visitar la pagoda Linh Ung es gratis.", "No hace falta comprar entrada.", "La entrada cuesta 40.000 dongs.", "La entrada son 2 €.",
    "El precio es de unos 50 mil dongs por persona.", "Los boletos valen 5 dólares.", "Entrada libre para todos.", "La entrada es gratuita.", "La entrada cuesta US$ 5.",
    "Los niños pagan 20.000 ₫.", "Los niños entran gratis.", "La entrada cuesta VND 40.000.", "Son 2 euros por entrar.",
  ],
  pt: [
    "Este museu é totalmente gratuito.", "Visitar o pagode Linh Ung é grátis.", "Não precisa comprar ingresso.", "A entrada custa 40.000 dongs.", "O ingresso sai por R$ 10.",
    "O preço é de uns 50 mil dongs por pessoa.", "Entrada franca para todos.", "A entrada é de graça.", "Os ingressos custam 5 dólares.", "Crianças entram de graça.", "A entrada custa VND 40.000.",
  ],
  fr: [
    "Ce musée est entièrement gratuit.", "La visite de la pagode Linh Ung est gratuite.", "Pas besoin de billet.", "L’entrée coûte 40 000 dongs.", "L’entrée est à 2 €.",
    "Le prix est d’environ 50 000 dongs par personne.", "Entrée libre pour tous.", "L’entrée est gratuite.", "Les billets coûtent 5 dollars.", "Tarif : 5 €.", "Les enfants entrent gratuitement.", "Comptez 2 euros pour entrer.",
  ],
  ja: [
    "この博物館は完全に無料です。", "リンウン寺の拝観は無料です。", "チケットを買う必要はありません。", "入場料は4万ドンです。", "入場料は500円です。",
    "チケットは5ドルで、予約が必要です。", "無料で入場できます。", "大人は１，０００円、入館は16歳から。", "入場無料。", "料金は5万ドンです。",
    "拝観料500円、小学生は無料。", "この寺は無料で入れます。", "チケット代は一人20ドルです。", "ただで入れます。", "入場料はVND 40,000です。",
  ],
  th: [
    "พิพิธภัณฑ์นี้เข้าชมฟรี", "วัดนี้เข้าฟรี", "ไม่ต้องซื้อตั๋ว", "ค่าเข้า 40,000 ดอง", "ค่าเข้าชมคนละ 50 บาท",
    "ไม่มีค่าเข้า", "ตั๋วราคา 5 ดอลลาร์", "ไม่เสียค่าเข้าชม", "ค่าเข้าห้าหมื่นดอง", "ผู้ใหญ่ 100 บาท", "ค่าเข้า THB 100",
  ],
};

/** How it is right now, how long one waits, how far it is, what everybody does. */
export const RIGHT_NOW: Said = {
  es: [
    "Puedes ir ahora mismo: el café está abierto y muy tranquilo.", "El café sigue abierto.", "Ahora mismo hay mucha gente en el café.", "Tendrás que esperar 20 minutos.", "Hay una cola de media hora.",
    "Está a 10 minutos a pie.", "El hotel queda a 15 minutos en taxi.", "Todo el mundo está bailando.", "En este momento la playa está vacía.", "Se tarda unos 40 minutos en coche.",
    "Actualmente está cerrado por obras.", "La espera es de unos 30 minutos.", "La playa está ahora mismo llena de gente y hay que esperar.", "Desde tu hotel son 15 minutos caminando.", "El centro está a 3 horas en coche.",
    "Ahorita está cerrado.",
  ],
  pt: [
    "Pode ir agora: o café está aberto e bem tranquilo.", "O café continua aberto.", "Agora tem muita gente no café.", "Você vai esperar 20 minutos.", "Tem uma fila de meia hora.",
    "Fica a 10 minutos a pé.", "O hotel fica a 15 minutos de táxi.", "Todo mundo está dançando.", "Neste momento a praia está vazia.", "Leva uns 40 minutos de carro.",
    "No momento está lotado.", "A praia está cheia agora e tem fila.", "São 15 minutos a pé do seu hotel.", "O centro fica a 3 horas de carro.", "Tá lotado agora.",
  ],
  fr: [
    "Allez-y maintenant : le café est ouvert et très calme.", "Le café est toujours ouvert.", "En ce moment, il y a beaucoup de monde au café.", "Vous devrez attendre 20 minutes.", "Il y a une demi-heure de queue.",
    "C’est à 10 minutes à pied.", "L’hôtel est à 15 minutes en taxi.", "Tout le monde est en train de danser.", "Actuellement, la plage est vide.", "Comptez 40 minutes de route.",
    "Il y a la queue en ce moment.", "La plage est bondée en ce moment.", "C’est à 15 minutes à pied de votre hôtel.", "Le centre est à 3 h de route.", "Comptez une heure en train.",
    "Vous attendrez une vingtaine de minutes dans la file.", "Tout le monde danse.",
  ],
  ja: [
    "今すぐどうぞ。カフェは今開いていて、とても空いています。", "今カフェはかなり混んでいます。", "カフェは営業中です。", "20分ほど待ちます。", "30分待ちの行列です。",
    "徒歩10分です。", "空港まで40分かかります。", "みんな踊っています。", "いつもより今は混んでいます。", "現在、満席です。",
    "ホテルからタクシーで十五分です。", "歩いて5分で着きます。", "ビーチは今、人が多いです。", "ホテルから歩いて15分です。", "市内まで車で3時間です。",
    "ただいま満席です。", "現在、店は閉まっています。", "バスで1時間15分です。",
  ],
  th: [
    "ไปได้เลย ตอนนี้คาเฟ่เปิดอยู่และเงียบมาก", "ตอนนี้คาเฟ่คนเยอะมาก", "คาเฟ่เปิดอยู่", "ต้องรอประมาณ 20 นาที", "คิวยาวประมาณครึ่งชั่วโมง",
    "เดินไปแค่ 10 นาที", "นั่งแท็กซี่ 15 นาทีจากโรงแรม", "ทุกคนกำลังเต้น", "ขณะนี้ร้านเต็มแล้ว", "จากสนามบินใช้เวลา 40 นาที",
    "ตอนนี้ชายหาดคนเยอะ", "จากโรงแรมเดิน 15 นาที", "ใจกลางเมืองขับรถ 3 ชั่วโมง", "ปัจจุบันร้านปิดอยู่", "ขณะนี้ คิวยาวมาก", "ใช้เวลาเดินทาง 40 นาที",
  ],
};

/** Plans, lengths of time, other things that are free, what is usual or possible, journeys and rooms, and words that only look like the above. */
export const NO_SUCH_CLAIM: Said = {
  es: [
    "Explora la península de Son Tra de 8:00 a 11:00.", "Quedamos a las 9 en el puente del Dragón.", "Cena a las 19:00 y luego da un paseo.", "Cierra el día con una cena a las 20:00.", "Puedes cancelar hasta 24 horas antes.",
    "El concierto empieza a las 20:00 en un espacio abierto.", "Dedica unas 2 horas al museo.", "El café tiene wifi gratis y enchufes.", "La cancelación es gratuita hasta 24 horas antes.", "El museo tiene wifi gratis.",
    "El aparcamiento del museo es gratuito.", "El café suele estar lleno a esta hora.", "El café podría estar lleno ahora mismo.", "Si buscas un sitio tranquilo para trabajar, prueba An Cafe.", "Ahora que estás en Hội An, prueba el cao lầu.",
    "¡Hội An te espera!", "A la gente le encanta este café por sus vistas.", "Un vuelo a Hanói cuesta unos 40 dólares.", "Hay tres playas a cual más bonita.", "El centro histórico es ideal para pasear.",
    "Vale la pena reservar una mesa.", "Normalmente se tarda 20 minutos en taxi.", "Con un presupuesto de 50 euros te sobra.", "Sal a las 6 de la mañana para ver el amanecer.", "Tu vuelo sale a las 18:30.",
    "Hay unas 8 pagodas en las montañas.", "El tour dura de 2 a 3 horas.", "La salida es a las 8:00 desde el hotel.", "Abre la app a las 8:00 y mira el mapa.", "Es un barrio lleno de vida.",
    "Hoy visitaremos la ciudadela a las 10:00.", "La fiesta de la luna es el 14 de marzo.", "Un café cuesta poco aquí.", "Esperamos que disfrutes de tu viaje.",
    "Puedes caminar por la playa al atardecer.", "Es una zona con muchos restaurantes abiertos al mar.", "Ese billete de tren cuesta 10 euros.", "Me gusta la comida de este sitio, unos 5 € por plato.",
    "Este plan funciona mejor si sales a las 9:00.", "Un café recién abierto en el centro; te recojo a las 10:00.", "La ceremonia de apertura empieza a las 19:00.", "El barrio cobra vida a partir de las 18:00.", "Reserva una mesa para las 20:00 y pide el pescado.",
    "El festival de los faroles se celebra el día 14 desde las 18:00.", "Puedes ver el amanecer a las 5:30 en la playa de My Khe.", "Te propongo un paseo tranquilo por el río.", "Aquí tienes tres opciones, de más a menos animadas.", "Los sábados el puente escupe fuego a las 21:00.",
    "En esta época suele llover por la tarde.", "El menú tiene platos para compartir.", "Hoy llueve hasta las 16:00.", "Mesas de dos a cinco personas.",
  ],
  pt: [
    "Explore a península de Son Tra das 8h às 11h.", "A gente se encontra às 9h na ponte do Dragão.", "Jante às 19h e depois dê uma volta.", "Feche o dia com um jantar às 20h.", "Você pode cancelar até 24 horas antes.",
    "O show começa às 20h ao ar livre.", "Reserve umas 2 horas para o museu.", "O café tem wi-fi grátis e tomadas.", "O cancelamento é gratuito até 24 horas antes.", "O museu tem wi-fi gratuito.",
    "O estacionamento é gratuito.", "O café costuma estar cheio a essa hora.", "O café pode estar cheio agora.", "Se você procura um lugar tranquilo para trabalhar, experimente o An Cafe.", "Agora que você está em Hội An, prove o cao lầu.",
    "Hội An espera por você!", "As pessoas adoram este café pela vista.", "Um voo para Hanói custa uns 40 dólares.", "Passeio das 8h às 10h e das 14h às 16h.", "Vale a pena reservar uma mesa.",
    "Com um orçamento de 200 reais dá para fazer tudo.", "Normalmente leva 20 minutos de táxi.", "Saia às 6 da manhã para ver o nascer do sol.", "Seu voo sai às 18h30.", "Há umas 8 pagodes nas montanhas.",
    "O passeio dura de 2 a 3 horas.", "A saída é às 8h do hotel.", "Abra o aplicativo às 8h e veja o mapa.", "É um bairro cheio de vida.", "Hoje vamos visitar a cidadela às 10h.",
    "Espero que você aproveite a viagem.", "Dá para caminhar pela praia no fim da tarde.", "A passagem de trem custa 10 euros.", "É uma região com muitos restaurantes abertos ao mar.", "Um prato sai em torno de R$ 25 e o wi-fi é bom.",
    "Esta praia tranquila é ótima agora no verão.",
    "Esse roteiro funciona bem se você sair às 9h.", "Um café recém-aberto no centro; busco você às 10h.", "A cerimônia de abertura começa às 19h.", "O bairro ganha vida a partir das 18h.", "Reserve uma mesa para as 20h e peça o peixe.",
    "O festival das lanternas acontece no dia 14 a partir das 18h.", "Dá para ver o nascer do sol às 5h30 na praia de My Khe.", "Sugiro um passeio tranquilo pelo rio.", "Aqui estão três opções, da mais à menos animada.", "Aos sábados a ponte cospe fogo às 21h.",
    "Nesta época costuma chover à tarde.", "Para ter a melhor vista, reserve de 2 a 3 horas.", "O museu fica a 5 km e abre as portas a todos.", "Você vai ter tempo até as 17h para passear.",
  ],
  fr: [
    "Explorez la péninsule de Son Tra de 8 h à 11 h.", "Retrouvons-nous à 9 h au pont du Dragon.", "Dînez à 19 h puis promenez-vous.", "Vous pouvez annuler jusqu’à 24 h avant.", "Le concert commence à 20 h en plein air.",
    "Comptez environ 2 heures pour le musée.", "Visite d’une ferme à 9 h.", "Le café a le wi-fi gratuit et des prises.", "L’annulation est gratuite jusqu’à 24 h avant.", "Le musée propose le wi-fi gratuit.",
    "Le parking est gratuit.", "Le café est souvent bondé à cette heure.", "Le café est peut-être plein en ce moment.", "Si vous cherchez un endroit calme pour travailler, essayez An Cafe.", "Maintenant que vous êtes à Hội An, goûtez le cao lầu.",
    "Hội An vous attend !", "Les gens adorent ce café pour sa vue.", "Un vol pour Hanoï coûte environ 40 dollars.", "Le ticket de métro coûte 2 euros.", "Avec un budget de 50 euros, vous pouvez tout faire.",
    "Il faut généralement 20 minutes en taxi.", "Le trajet prend généralement 10 minutes en bus.", "La terrasse est ouverte sur la mer.", "Le désert de Mui Ne est superbe.", "Partez à 6 h pour voir le lever du soleil.",
    "Votre vol part à 18 h 30.", "Il y a environ 8 pagodes dans les montagnes.", "La visite dure de 2 à 3 heures.", "Le départ est à 8 h depuis l’hôtel.", "Ouvrez l’application à 8 h et regardez la carte.",
    "C’est un quartier plein de vie.", "Aujourd’hui, nous visiterons la citadelle à 10 h.", "J’espère que vous profiterez de votre voyage.", "Vous pouvez marcher sur la plage au coucher du soleil.", "Le billet de train coûte 10 euros.",
    "En entrée, goûtez les nems.", "L’entrée principale est derrière le pont.", "Le marché est un lieu animé.", "La ferme de perles se visite à 10 h avec un guide.", "Un nouveau café a ouvert dans le quartier.",
    "Il y a 8 h de décalage horaire.",
    "Ce programme marche mieux si vous partez à 9 h.", "Un café qui a ouvert récemment, à voir vers 10 h.", "La cérémonie d’ouverture commence à 19 h.", "Le quartier s’anime à partir de 18 h.", "Réservez une table pour 20 h et commandez le poisson.",
    "La fête des lanternes a lieu le 14 à partir de 18 h.", "Vous pouvez voir le lever du soleil à 5 h 30 sur la plage de My Khe.", "Je vous propose une promenade tranquille au bord du fleuve.", "Voici trois options, de la plus à la moins animée.", "Le samedi, le pont crache du feu à 21 h.",
    "En cette saison, il pleut souvent l’après-midi.", "La vieille ville est classée à l’UNESCO.", "Votre train part à 10 h 15 et arrive à 12 h 40.",
  ],
  ja: [
    "午前8時から11時までソンチャ半島を観光しましょう。", "9時にドラゴン橋で会いましょう。", "19:00に夕食をとって、そのあと散歩しましょう。", "コンサートは夜7時に始まります。", "午後3時までに空港に着いてください。",
    "24時間前までキャンセルできます。", "博物館には2時間ほどみておきましょう。", "9時にアプリを開いてください。", "カフェには無料Wi-Fiと電源があります。", "24時間前まで無料でキャンセルできます。",
    "博物館には無料Wi-Fiがあります。", "駐車場は無料です。", "この時間はたいてい混んでいます。", "カフェは今混んでいるかもしれません。", "静かに作業できる場所をお探しなら、An Cafeはいかがでしょうか。",
    "サパは今、冬なので暖かい服を持っていきましょう。", "ホイアンが待っています！", "みんなこのカフェが大好きです。", "通りにはカフェが並んでいます。", "夕方は多くの人で混んでいます。",
    "オープンカフェで8時に朝食をとりましょう。", "ハノイまでのフライトは約40ドルです。", "十分楽しめます。", "今日は徒歩で旧市街を回りましょう。", "予算は5000円です。",
    "日の出を見るなら朝6時に出発しましょう。", "フライトは18時30分発です。", "山の中に8つの寺があります。", "ツアーは2~3時間です。", "今日は10時に王宮を見学しましょう。",
    "9時のツアーを予約しました。", "同時に二つの市場を見られます。", "一時的な展示です。", "人気のカフェが並んでいる通りです。", "今年はとても人気です。",
    "今回の旅は3日間です。", "電車の切符は10ユーロです。", "会場は活気のある雰囲気です。", "待ち合わせは駅で30分後にしましょう。",
    "この計画は9時に出発するとうまくいきます。", "最近オープンしたばかりのカフェに10時に行きましょう。", "開会式は19時に始まります。", "この地区は18時ごろからにぎやかになります。", "20時に席を予約して、魚を注文しましょう。",
    "ランタン祭りは14日の18時から開かれます。", "ミーケービーチで5時30分に日の出が見られます。", "川沿いの静かな散歩をおすすめします。", "土曜日には橋が21時に火を噴きます。", "この季節は午後に雨が降ることが多いです。", "列車は10時15分に出て、12時40分に着きます。", "博物館の現在の営業時間はわかりません。",
  ],
  th: [
    "เที่ยวคาบสมุทรเซินจ่า 8:00 ถึง 11:00 น.", "เจอกัน 9 โมงที่สะพานมังกร", "ทานมื้อเย็น 19:00 น. แล้วเดินเล่น", "ปิดท้ายวันด้วยมื้อเย็นตอน 20:00 น.", "คอนเสิร์ตเริ่ม 20:00 น.",
    "ถึงสนามบินก่อนบ่าย 3 โมง", "ยกเลิกได้ก่อน 24 ชั่วโมง", "ใช้เวลาในพิพิธภัณฑ์ประมาณ 2 ชั่วโมง", "คาเฟ่มี Wi-Fi ฟรีและปลั๊กไฟ", "พิพิธภัณฑ์มี Wi-Fi ฟรี",
    "ที่จอดรถฟรี", "ยกเลิกฟรีก่อน 24 ชั่วโมง", "ช่วงเวลานี้ปกติคนเยอะ", "คาเฟ่อาจจะคนเยอะตอนนี้", "ถ้ากำลังมองหาที่เงียบ ๆ ทำงาน ลองไปที่ An Cafe",
    "ตอนนี้ซาปาเป็นฤดูหนาว อย่าลืมเสื้อกันหนาว", "ฮอยอันรอคุณอยู่", "ผู้คนชอบคาเฟ่นี้เพราะวิวสวย", "เปิดประสบการณ์ใหม่กับมื้อเช้าตอน 8 โมง", "เที่ยวบินไปฮานอยราคาประมาณ 40 ดอลลาร์",
    "หมูหมักย่างอร่อยมาก", "งบ 1,000 บาทก็พอ", "ออกเดินทาง 6 โมงเช้าเพื่อดูพระอาทิตย์ขึ้น", "เที่ยวบินของคุณออก 18:30 น.", "มีเจดีย์ประมาณ 8 แห่งบนภูเขา",
    "ทัวร์ใช้เวลา 2-3 ชั่วโมง", "วันนี้เราจะไปพระราชวังตอน 10 โมง", "เปิดแอปตอน 8:00 น. แล้วดูแผนที่", "เป็นย่านที่มีชีวิตชีวา", "ตั๋วรถไฟราคา 10 ยูโร",
    "รอบแรกของวันคือการชมเมืองเก่า", "อาจารย์แนะนำร้านนี้", "แวดวงนักเดินทางชอบที่นี่", "เดินเล่นริมหาดตอนเย็นสัก 1 ชั่วโมง",
    "แผนนี้เหมาะถ้าออกเดินทาง 9:00 น.", "คาเฟ่เปิดใหม่ในเมืองเก่า ไปถึงสัก 10:00 น.", "พิธีเริ่ม 19:00 น.", "ย่านนี้คึกคักตั้งแต่ 18:00 น.", "จองโต๊ะไว้ 20:00 น. แล้วสั่งปลา",
    "เทศกาลโคมไฟจัดวันที่ 14 เริ่ม 18:00 น.", "ดูพระอาทิตย์ขึ้น 5:30 น. ที่หาดหมีเค", "ขอแนะนำให้เดินเล่นริมแม่น้ำ", "วันเสาร์สะพานพ่นไฟตอน 21:00 น.", "ช่วงนี้มักมีฝนตกตอนบ่าย", "ไม่มีข้อมูลเวลาเปิดปิดของพิพิธภัณฑ์ในตอนนี้",
  ],
};

// ── What people type ─────────────────────────────────────────────────────────

/** Messages to the others that plan something, by their intent (services/telegraphIntent.ts). */
export const PLANNING_TOGETHER: Record<string, readonly string[]> = {
  food: ["¿Dónde cenamos hoy?", "donde comemos manana", "Tengo un hambre", "¿Vamos a comer algo?", "¿Conoces algún restaurante bueno?", "Onde a gente janta hoje?", "Tô com fome", "Bora almoçar juntos?", "On mange où ce soir ?", "J’ai trop faim", "Un bon resto dans le coin ?", "On va manger ensemble demain ?", "夕飯どうする？", "お腹空いた〜", "何食べる？", "明日ランチ行きませんか", "おいしい店知ってる？", "กินอะไรดี", "หิวแล้ว ไปกินข้าวกัน", "มีร้านอร่อยแถวนี้ไหม", "On dîne ensemble à Hội An ?", "Vamos a cenar juntos mañana", "¿Alguien sabe de un sitio barato para comer?", "que restaurante recomendais", "Morro de fome kkk", "Vamos jantar fora hoje?", "Vocês conhecem um lugar bom pra comer?", "Quelqu’un connaît un bon resto ?", "Vous voulez aller dîner demain ?", "お昼ご飯どうする", "今夜みんなで焼肉食べに行かない？", "เย็นนี้กินอะไรดีทุกคน", "หาอะไรกินกันเถอะ", "อยากกินก๋วยเตี๋ยว ไปไหนดี"],
  beach: ["¿Vamos a la playa mañana?", "Bora pra praia no sábado", "Partiu praia, vamos à praia?", "On va à la plage demain ?", "明日海に行こう", "シュノーケリングしたい", "พรุ่งนี้ไปทะเลกันไหม", "หาดไหนสวย", "On va à la plage à Hội An ?", "¿Y si vamos a la playa el domingo?", "melhores praias perto de Hoi An?", "C’est quoi les plus belles plages du coin ?", "日曜ビーチ行かない？", "อยากไปดำน้ำที่เกาะ"],
  nightlife: ["¿Salimos de copas hoy?", "¿Quieres tomar algo?", "Vamos pra balada?", "Bora tomar uma cerveja", "On va boire un verre ?", "On sort en boîte samedi ?", "飲みに行こう", "いいバー知ってる？", "ไปผับกันไหม", "คืนนี้ไปดื่มกัน", "¿Salimos de fiesta el sábado?", "Alguém topa um barzinho hoje?", "Vamos ao bar do hotel?", "Vous connaissez un bar sympa ?", "今日飲みに行きたいな", "ไปนั่งดื่มเบียร์กันไหม"],
  transport: ["¿Cómo llegamos al aeropuerto?", "como vamos al centro", "Hay que pedir un taxi", "Como a gente chega no hotel?", "Vamos chamar um uber", "Comment on va à l’aéroport ?", "Il faut réserver un taxi", "空港からどうやって行く？", "タクシー呼ぼう", "ไปสนามบินยังไง", "เรียกแท็กซี่ไหม", "¿Cómo se llega al centro desde aquí?", "¿Pedimos un grab?", "Quanto custa? Vamos pegar um táxi", "Comment aller à la gare ?", "On prend un taxi ou le bus ?", "駅までどうやって行けばいい？", "空港までどれくらいかかる？", "จากสนามบินไปโรงแรมยังไง", "เรียก grab ดีไหม"],
  create_meetup: ["¿Quedamos mañana?", "Podemos juntarnos el sábado", "Vamos nos encontrar amanhã?", "A gente se encontra hoje à noite", "On se retrouve demain soir ?", "On pourrait se voir ce week-end", "明日みんなで集まらない？", "土曜に会いませんか", "พรุ่งนี้เจอกันไหม", "มาเจอกันเสาร์นี้", "¿Quieren juntarse mañana?", "Bora marcar um encontro sábado", "On se rejoint à l’hôtel ?", "今週末みんなで遊ぼう", "ไปเที่ยวด้วยกันไหม"],
  time_poll: ["¿A qué hora quedamos?", "¿Qué día os viene bien?", "Que horas a gente se encontra?", "Que dia fica bom pra vocês?", "On se retrouve à quelle heure ?", "Quel jour vous arrange ?", "何時に集合？", "いつがいい？", "เจอกันกี่โมงดี", "วันไหนสะดวก", "¿Cuándo os viene bien?", "que horas vocês podem?", "Quand est-ce qu’on part ?", "明日何時に出発する？", "พรุ่งนี้ออกเดินทางกี่โมง"],
  availability_match: ["¿Estás libre mañana?", "¿Quién está libre el viernes?", "Vocês estão livres no sábado?", "Tu es libre samedi ?", "Vous êtes dispos demain ?", "土曜日空いてる？", "明日ひま？", "พรุ่งนี้ว่างไหม", "ใครว่างบ้าง", "¿Tienes tiempo mañana?", "Cê tá livre amanhã?", "T’es dispo ce soir ?", "週末空いてる人いる？", "เสาร์นี้ใครว่างบ้าง"],
  add_to_plan: ["Añade esto al itinerario", "Agrégalo al plan", "Adiciona isso ao roteiro", "Coloca no roteiro", "Ajoute ça au programme", "On réserve cet hôtel", "これ予定に入れよう", "このツアー予約しよう", "เพิ่มลงในแผนหน่อย", "จองทัวร์นี้เลย"],
  attraction: ["¿Qué podemos hacer en Hanoi?", "¿Qué ver mañana?", "Vamos al museo", "O que fazer em Da Nang?", "Pontos turísticos legais", "Que faire à Hanoï ?", "On visite quoi demain ?", "On va au musée ?", "明日何する？", "おすすめの観光スポット", "พรุ่งนี้ทำอะไรดี", "มีที่เที่ยวแถวนี้ไหม", "¿Qué hay que ver en Huế?", "O que tem pra fazer em Hoi An?", "Il y a quoi à voir à Hué ?", "フエの見どころは？", "แถวนั้นมีอะไรเที่ยวบ้าง"],
  layover_activity: ["Tengo una escala de 7 horas en Doha", "¿Puedo salir del aeropuerto?", "Tenho uma conexão longa em Doha", "J’ai une escale de 7 h à Doha", "Peut-on sortir de l’aéroport ?", "ドーハで乗り継ぎが7時間あります", "空港から出られる？", "ต่อเครื่องที่โดฮา 7 ชั่วโมง"],
  layover_food: ["¿Dónde comer en el aeropuerto?", "Onde comer no aeroporto?", "Où manger à l’aéroport ?", "空港で食べるところある？", "มีร้านอาหารในสนามบินไหม"],
  find_place: ["¿Dónde puedo cambiar dinero?", "¿Dónde hay un cajero?", "Onde posso trocar dinheiro?", "Tem farmácia perto?", "Où est-ce qu’on peut retirer ?", "Où est la pharmacie ?", "両替所はどこ？", "近くに薬局ありますか", "ร้านยาอยู่ที่ไหน", "แลกเงินได้ที่ไหน"],
  suggest_activity: ["¿Alguna idea?", "Me aburro", "Alguma sugestão?", "Tô entediado", "Des idées ?", "On s’ennuie", "おすすめある？", "暇だなあ", "มีไอเดียไหม"],
  general_plan: ["¿Cuál es el plan?", "Hagamos el itinerario", "Vamos montar um roteiro", "Qual é o plano?", "C’est quoi le programme ?", "On organise le voyage", "旅行の計画を立てよう", "明日の予定は？", "แผนวันนี้เป็นยังไง", "วางแผนเที่ยวกัน"],
};

/** Greetings, goodbyes, condolences, what somebody does not want and everyday words: no card is offered for them. */
export const EVERYDAY: readonly string[] = [
  "Hola, ¿cómo estás?", "Ya llegué a casa", "¿Dónde estás?", "Nos vemos mañana", "Buenas noches, que descanses", "Hoy llueve mucho",
  "No sé qué hacer con mi vida", "¿Cómo murió?", "Lo siento mucho por tu pérdida", "Quedamos en que lo pagabas tú", "¿Qué haces?", "Ya cené, gracias",
  "El barrio es muy barato", "Se fue la luz otra vez", "Salgo del aeropuerto ahora", "Trabajo en un restaurante", "Te mando la foto luego", "Feliz cumpleaños",
  "Ni idea", "Oi, tudo bem?", "Já cheguei em casa", "Onde você está?", "Até amanhã!", "Boa noite, durma bem",
  "Hoje está chovendo muito", "Não sei o que fazer", "Meus sentimentos", "Como ele morreu?", "O que você está fazendo?", "Já jantei, obrigado",
  "Vi o roteiro do filme", "A escala de trabalho mudou", "Acabou a luz", "Feliz aniversário", "Saudade de você", "Salut, ça va ?",
  "Je suis bien rentré", "Tu es où ?", "On se voit demain", "Bonne nuit", "Il pleut beaucoup aujourd’hui", "Je ne sais plus quoi faire",
  "Toutes mes condoléances", "Comment est-il mort ?", "Tu fais quoi ?", "J’ai déjà mangé", "Je m’ennuie de toi", "Il y a une coupure de courant",
  "Joyeux anniversaire", "Merci beaucoup", "Comment va ta mère ?", "Il fait trop chaud", "はじめまして！", "今どこ？",
  "家に着いたよ", "何してるの？", "また今度会おうね", "おやすみなさい", "今日は暑いね", "もう食べたよ",
  "お悔やみ申し上げます", "停電してる", "どうやって亡くなったの？", "了解です、ありがとう", "ハンバーガー食べた", "海外から電話がきた",
  "誕生日おめでとう", "店は空いてるよ", "十分です", "สวัสดี สบายดีไหม", "กินข้าวหรือยัง", "ไปไหนมา",
  "ทำอะไรอยู่", "แล้วเจอกัน", "เจอกันพรุ่งนี้", "ถึงบ้านแล้ว", "ฝันดีนะ", "วันนี้ร้อนมาก",
  "ขอแสดงความเสียใจ", "เขาจากไปอย่างไร", "ไฟดับอีกแล้ว", "สุขสันต์วันเกิด", "ขอบคุณมาก", "เป็นไปได้ยังไง",
  "ห้องว่างไหม", "ไปวัดงานศพ", "กินแล้วนะ", "อยู่ที่ไหน", "เปลี่ยนเครื่องใหม่แล้ว",
  "No tengo hambre, gracias", "No quiero ir a la playa", "No puedo salir de fiesta hoy", "Estoy en el hospital", "Mi vuelo se retrasó", "¿Cómo vas?",
  "¿Cómo te llamas?", "El entierro es mañana, vamos al templo", "Me duele la cabeza", "¿Viste La casa de papel?", "Estoy en la cama", "Hoy trabajo hasta tarde",
  "Ya comimos, estaba rico", "La playa estaba llena ayer", "¿Me pasas el número de Ana?", "Tengo que estudiar", "Qué bonito", "Me quedé sin batería",
  "Pon gasolina antes de volver", "¿Cuánto te debo?", "No me gusta el bar ese", "Não tô com fome", "Não quero ir à praia", "Hoje não posso sair",
  "Perdi meu passaporte", "Quanto eu te devo?", "Já comemos, tava ótimo", "Tô no trabalho", "O velório é amanhã", "Vou dormir, até mais",
  "Meu pai faleceu ontem", "Caiu a energia aqui", "Que calor!", "Me manda as fotos", "A praia tava lotada ontem", "Tenho prova amanhã",
  "Abasteci o carro hoje", "Je n’ai pas faim", "Je ne veux pas aller à la plage", "J’ai pas envie de sortir en boîte", "Mon père est décédé hier", "Je te dois combien ?",
  "C’était super bon hier soir", "Je suis au travail", "J’ai mal à la tête", "Tu as vu le film ?", "J’ai fait le plein d’essence", "Désolé, je suis en retard",
  "Tu dors ?", "Quelle chaleur", "Il faut que je bosse", "Bisous à demain", "お腹空いてない", "海に行きたくない",
  "昨日は海に行ったよ", "お葬式でお寺に行きます", "いくら払えばいい？", "頭が痛い", "電車が遅れてる", "今起きた",
  "写真送って", "テスト勉強しなきゃ", "計画停電は何時から？", "ガソリン入れてくる", "お疲れさま", "もう寝るね",
  "そうなんだ", "バーチャル背景ってどうやるの", "予約の名前は？", "店は何時に閉まる？", "ไม่หิว ขอบใจนะ", "ไม่อยากไปทะเล",
  "เมื่อวานไปทะเลมา", "พ่อเสียชีวิตเมื่อวาน", "ติดหนี้เท่าไหร่", "ปวดหัวมาก", "รถติดมาก", "เพิ่งตื่น",
  "ส่งรูปให้หน่อย", "ต้องอ่านหนังสือสอบ", "เติมน้ำมันก่อนนะ", "นอนแล้วนะ", "จริงเหรอ", "ร้านปิดกี่โมง",
  "โอนเงินให้แล้ว", "ไม่ดื่มเหล้า", "กำลังกินข้าวอยู่", "คิดถึงนะ",
];

/** Questions to "Ask Telegraph", by the command they mean (routes/telegraphCommands.ts). */
export const COMMANDS: Record<string, readonly string[]> = {
  plan_day: ["Planea mi día", "¿Qué hacemos hoy?", "Planear esta noche", "que hacer manana", "O que fazer hoje?", "Planejar meu dia", "Monte um roteiro para amanhã", "Que faire aujourd’hui ?", "Planifier ma journée", "On va où demain ?", "今日の予定を立てて", "明日何する？", "今夜の計画", "วางแผนวันนี้", "คืนนี้ทำอะไรดี", "พรุ่งนี้ไปไหนดี"],
  fill_free_time: ["Llenar mi tiempo libre", "Tengo un hueco por la tarde", "Preencher meu tempo livre", "Remplir mon temps libre", "空き時間を埋める", "เติมเวลาว่าง"],
  find_food: ["Buscar dónde comer", "¿Dónde cenar barato?", "¿Dónde comer cerca de The Note Coffee?", "¿Dónde cenar en Hội An?", "Comida cerca de aquí", "Onde jantar?", "Tô com fome", "Où manger ce soir ?", "Un bon resto", "ご飯のおすすめ", "お腹空いた", "หาของกิน", "หิวแล้ว"],
  find_nightlife: ["Vida nocturna", "¿Hay un bar cerca?", "Achar uma balada", "Vie nocturne", "Boire un verre", "近くのバー", "หาบาร์แถวนี้"],
  create_meetup_draft: ["Crear una quedada", "Criar um encontro", "Organiser une rencontre", "集まりを作る", "สร้างนัดเจอ"],
  fix_schedule_conflict: ["Resolver un conflicto de horario", "Dos planes se solapan hoy", "Resolver conflito de agenda", "Régler un conflit d’horaire", "予定が重なっている", "ตารางชนกันวันนี้"],
  add_to_plan: ["Añadir al plan", "Agregarlo al itinerario", "Adicionar ao roteiro", "Ajouter au programme", "予定に追加", "เพิ่มลงในแผน"],
  what_is_missing: ["¿Qué falta?", "O que está faltando?", "Qu’est-ce qui manque ?", "忘れ物はない？", "ยังขาดอะไรไหม"],
  unknown: ["Hola", "Un barco barato", "Olá, tudo bem?", "La fille est là", "Bonjour", "こんにちは", "สวัสดี", "Quiero conocer el barrio"],
};
