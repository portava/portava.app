/**
 * The Spanish, Portuguese and French words for intentWords.ts, written without accents, because many people leave them out;
 * the text is read without them too. A word that means something else without its accent is in ROMANCE_SAFE_ACCENTED.
 *
 * Words that would find what nobody asked for are left out or stand with their neighbours: "mar" is also March, "costa" is in
 * Costa Rica, "la mañana" is the morning, "seguro de viaje" an insurance, "seul" Seoul in Portuguese and "alone" in French.
 */
type Field = 'timeSignal' | 'category' | 'social';
type Word = readonly [Field, string, RegExp];

/** Whole words only: a space stands before and behind each of them, see plain() in intentWords.ts. */
const words = (list: string): RegExp => new RegExp(` (?:${list.trim().replace(/\s*,\s*/g, '|')}) `);

export const ROMANCE_WORDS: readonly Word[] = [
  ['timeSignal', 'tonight', words('esta noche, hoy (?:por|en|de|a) la noche, esta noite, nesta noite, hoje (?:a|de|pela) noite, ce soir, cette nuit')],
  ['timeSignal', 'tomorrow', words('manana, amanha, demain')],
  ['timeSignal', 'this_weekend', words('fin de semana, fines de semana, finde, fim de semana, fins de semana, final de semana, finais de semana, week ends?, fin de semaine')],
  // The order counts, as in English: a bar is not food.
  ['category', 'nightlife', words(`vida nocturna, (?:salir|ir) de (?:noche|fiesta|copas|rumba), discotecas?, bares, clubes, club nocturno, copas, cocteles, coctelerias?, antros?,
    vida noturna, baladas?, boates?, festas?(?! junina| nacional), barzinhos?, botecos?, casas? noturnas?, noitada, danceterias?,
    vie nocturne, boites? de nuit, en boite, discotheques?, sortir le soir, faire la fete, soirees?, aperos?, bars a (?:vin|cocktails)`)],
  ['category', 'food', words(`comidas?, comer, restaurantes?, cafeterias?, desayunos?, desayunar, almuerzos?, almorzar, cena(?! cultural| musical| noturna| artistica), cenas, cenar, gastronomia, gastronomic[oa]s?, mariscos?, marisquerias?, hambre, taquerias?, heladerias?, platos tipicos,
    almocos?, almocar, jantar, jantares, lanches?, lanchonetes?, cafe da manha, frutos do mar, fome, culinaria, padarias?, churrascarias?, sobremesas?, pratos tipicos, petiscos?,
    manger, restos?, petits? dejeuners?, dejeuners?, gastronomie, gastronomiques?, fruits de mer, faim, nourriture, bouffe, boulangeries?, patisseries?, specialites culinaires`)],
  ['category', 'beach', words(`playas?, islas?, (?:el|al) mar, nadar, banarse, litoral, oceano, la costa(?! azul), careteo,
    praias?, ilhas?, (?:o|no|ao|do|de|vista|beira) mar, plages?, iles?(?! de france), la mer, bords? de mer, nager, baignades?, se baigner`)],
  ['category', 'adventure', words(`senderismo, excursionismo, caminatas?, escalada, escalar, surfear, buceo, bucear, aventuras?, aire libre, naturaleza, bicicletas?, en bici, ciclismo, parapente, tirolesas?, cascadas?,
    trilhas?, caminhadas?, surfe, surfar, mergulho, mergulhar, ar livre, natureza, caiaque, cachoeiras?, montanhas?, rapel, de bike,
    randonnees?, escalade, grimper, surfer, plongee, plonger, aventures?, plein air, velos?, montagnes?, tyrolienne`)],
  ['category', 'culture', words(`museos?, galerias? de arte, exposicion, exposiciones, templos?, iglesias?, catedral, catedrales, mezquitas?, cultura, culturales, artes?, artesanias?, historia, historic[oa]s?, patrimonio, monumentos?, ruinas, casco antiguo,
    museus?, exposicao, exposicoes, igrejas?, catedrais, mesquitas?, mosteiros?, artesanato, cidade antiga,
    musees?, galeries?, expositions?, eglises?, cathedrales?, mosquees?, culturels?, culturelles?, histoire, historiques?, patrimoine, chateaux?, artisanat, vieille ville`)],
  ['social', 'solo', words('sola, solas, por mi cuenta, sozinh[oa]s?, por conta propria, seule?, en solitaire, en solitario')],
  ['social', 'crew', words('viajes? en grupo, grupo del viaje, viage(?:m|ns) em grupo, grupo da viagem, galera, voyages? en groupe, groupe du voyage')],
  ['social', 'group', words('amig[oa]s?, grupos?, turma, amis, amies, un ami, une amie, groupes?, copains, copines, potes, a plusieurs')],
];

/** What has one of the words in it and means something else: the morning, the day after tomorrow, "only one", Seoul, a town in Brazil. Taken out before the words are looked for. */
export const ROMANCE_OTHERS = / (?:(?:la|una|esta|cada|pasado|media|toda la) manana|depois de amanha|apres demain|(?:em|en|une?|le|la|pas) seule?|porto seguro)(?= )/g;

/** Words that English has as well, but does not search with. Only somebody who has the app in another language means them this way. */
export const ALSO_ENGLISH: readonly Word[] = [
  ['category', 'nightlife', words('cocktails?, fiestas?, drinks')],
  ['category', 'food', words('restaurants, cafes, diners?, tapas, brasseries?')],
  ['category', 'beach', words('snorkeling')],
  ['category', 'adventure', words('kayaks?, treks, trekking, rando, cascades?, canopy')],
  ['category', 'culture', words('arts, temples, monuments?, pagod[ae]s?, expos?, ruines')],
];

export const ROMANCE_SAFE = words(`segur[ao]s?(?! (?:que|de (?:viajes?|vida|salud)|viage(?:m|ns)|medicos?|saude)), seguridad, seguranca, verificad[oa]s?, confiables?, confiavel, confiaveis, de confian[zc]a,
  securite, securisee?s?, verifiee?s?, de confiance, fiables?`);
/** "sur la plage" is no safe beach, and "sure" is English: here the accent counts. */
export const ROMANCE_SAFE_ACCENTED = words('sûre?s?(?! de| que)');

/** The cities of KNOWN_CITIES in compassIntent.ts that have another name in one of the three languages. An accent alone makes no other name. */
export const ROMANCE_CITIES: Readonly<Record<string, RegExp>> = Object.fromEntries(Object.entries({
  Manila: 'manille, manilha', Bangkok: 'bangcoc, bangcoque, banguecoque', 'Hong Kong': 'hong ?kong', Singapore: 'singapura?, cingapura, singapour', Tokyo: 'tokio, toquio', Osaka: 'osaca', Kyoto: 'kioto, quioto',
  Seoul: '(?:em|en) seul, seul(?= core[ai]a)', Taipei: 'taipe', London: 'londres', Berlin: 'berlim', Amsterdam: 'amsterda, amsterdao', Rome: 'roma(?! norte| sur)', Barcelona: 'barcelone', Lisbon: 'lisboa, lisbonne',
  Vienna: 'viena, vienne', Prague: 'praga', Budapest: 'budapeste', Athens: 'atenas, athenes', Istanbul: 'estambul, istambul', Cairo: 'le caire',
  'Cape Town': 'ciudad del cabo, cidade do cabo, (?:au|le) cap(?! (?:sur|vert|ferret|d|corse|nord|horn))', Marrakech: 'marraquech, marraquexe, marrakesh', 'New York': 'nueva york, nova york, nova iorque, new york', Sydney: 'sidney',
}).map(([city, names]) => [city, words(names)]));
