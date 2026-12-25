/**
 * The two checks of layoverAssistantWords.ts for Spanish, Portuguese and French.
 *
 * The detector finds a word with and without its accents (compass/writtenForms.ts). The admitted words are written out in
 * every form, so the lists stay closed. What English leaves out is left out here as well: "can", "may", "must", "have",
 * "there is", "need", "fit", "easy", "recommend", "all", "enough", any number, and whatever says when or where.
 */
import { wholeWords } from "../../compass/writtenForms.js";

const raw = String.raw;
const claim = (words: string) => wholeWords(words, "giu");

// ── The detector ─────────────────────────────────────────────────────────────

// Our own "Quick City Tour" (catalogs/<language>/layoverIdea.ts) may be named where a plan for the city may: its "quick" says nothing about the time that is left.
const CLOCK = raw`\d{1,2} ?(?::|\.|h) ?\d{2}|\d{1,2} ?(?:h|hs|hrs|horas?|heures?)|\d{1,2} ?[ap]\.? ?m\.?`;

export const SPANISH_CLAIMS = {
  clock: claim(raw`${CLOCK}|las? \d{1,2}|(?:a|sobre|hasta|desde|de) las? (?:una|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|once|doce)|medianoche|mediodía|mañana|tardes?|noches?|hoy|madrugada|amanecer|anochecer`),
  time: claim(raw`tiempo|minut\p{L}+|horas?|segundos?|ratos?|ratito|momentos?|rápid\p{L}+(?! por la ciudad)|pronto|temprano|antes|después|luego|mientras|todavía|aún|ya|ahora|actualmente|prisas?|apur\p{L}+|calma|larg[oa]|cort[oa]|suficient\p{L}+|bastante|sobra|margen|plazo|límite|quedan?|faltan?|hasta|dentro de|enter[oa]|vuelv\p{L}+|volver|regres\p{L}+|retorn\p{L}+|días?`),
  entry: claim(raw`visas?|visados?|pasaportes?|fronter\p{L}+|aduanas?|inmigración|migración|permis\p{L}+|permit\p{L}+|autoriz\p{L}+|entrar|entras|entrada|entre en el país|ingres\p{L}+|trámites?`),
  leaving: claim(raw`sal|salir|sales?|salimos|salgas?|saliendo|salid\p{L}+|afuera|fuera|ciudad|centro|casco antiguo|barrios?|explor\p{L}+|visit\p{L}+|turis\p{L}+|recorr\p{L}+|pase[aeo]\p{L}*|excursión|taxi|uber|grab|bus|autobús|tren|metro|coche|carro|auto|museos?|templos?|playas?|mercados?|parques?|ve|vete|vamos`),
  safe: claim(raw`segur\p{L}+|riesg\p{L}+|peligr\p{L}+|preocup\p{L}+|garantiz\p{L}+|garantía|sin problemas?|no hay problema|sin duda|con confianza|tranquilízate`),
  operations: claim(raw`seguridad|controles|control|puertas?|embarqu\p{L}+|embarc\p{L}+|vuelos?|avión|aviones|despeg\p{L}+|aterriz\p{L}+|retras\p{L}+|demor\p{L}+|cancelad\p{L}+|puntual\p{L}*|colas?|filas?|esperas?|esperar|esperes?|llen[oa]s?|vací[oa]s?|concurrid\p{L}+|abiert\p{L}+|abr\p{L}+|cerrad\p{L}+|cierr\p{L}+|facturación|conexión|conexiones`),
};

export const PORTUGUESE_CLAIMS = {
  clock: claim(raw`${CLOCK}|\u00E0s? uma|(?:às|das) (?:\d{1,2}|duas|três|quatro|cinco|seis|sete|oito|nove|dez|onze|doze)|meia-noite|meio-dia|manhã|amanhã|tardes?|noites?|hoje|madrugada|amanhecer|anoitecer`),
  time: claim(raw`tempo|minut\p{L}+|horas?|segundos?|momentos?|instantes?|rápid\p{L}+(?! pela cidade)|logo|cedo|antes|depois|enquanto|ainda|já|agora|atualmente|pressa|corr\p{L}+|apress\p{L}+|calma|long[oa]|curt[oa]s?|suficient\p{L}+|bastante|sobra|folga|margem|prazo|limite|restam?|faltam?|até|dentro de|inteir[oa]|volt\p{L}+|retorn\p{L}+|dias?`),
  entry: claim(raw`vistos?|passaportes?|fronteiras?|alfândega|imigração|permiss\p{L}+|permit\p{L}+|autoriz\p{L}+|entrar|entrada|entre no país|ingress\p{L}+`),
  leaving: claim(raw`sair|saia|sai|saindo|saída|saídas|fora|cidade|centro|bairros?|explor\p{L}+|visit\p{L}+|turis\p{L}+|percorr\p{L}+|passe(?:ar|ie|io|ios|ando)|excursão|táxi|uber|grab|ônibus|trem|metrô|carro|museus?|templos?|praias?|mercados?|parques?|vá|vamos`),
  safe: claim(raw`segur\p{L}+|risc\p{L}+|arrisc\p{L}+|perig\p{L}+|preocup\p{L}+|garant\p{L}+|sem problemas?|sem dúvida|com certeza|tranquilize-se`),
  operations: claim(raw`segurança|controles?|portão|portões|embarqu\p{L}+|embarc\p{L}+|voos?|avião|aviões|decol\p{L}+|pous\p{L}+|atras\p{L}+|cancelad\p{L}+|no horário|pontual\p{L}*|filas?|esperas?|esperar|espere|chei[oa]s?|lotad\p{L}+|vazi[oa]s?|movimentad\p{L}+|abert\p{L}+|abr\p{L}+|fechad\p{L}+|fech\p{L}+|check-in|conexão|conexões`),
};

/** "Sûr" is safe and "sur" is on, so that accent has to be there. */
export const FRENCH_CLAIMS = {
  clock: claim(raw`${CLOCK}|(?:une|deux|trois|quatre|cinq|six|sept|huit|neuf|dix|onze) heures?|midi|minuit|matins?|matinée|soirs?|soirées?|après-midi|nuits?|demain|aujourd'hui|aube`),
  time: claim(raw`temps|minutes?|heures?|secondes?|moments?|instants?|rapide\p{L}*(?! de la ville)|vite|bientôt|tôt|tard|avant|après|pendant(?! (?:l' ?|votre |une |cette )escale)|encore|déjà|toujours|maintenant|actuellement|pressée?s?|presser|dépêch\p{L}+|hâte|longue?s?|courte?s?|largement|assez|suffi\p{L}+|restent?|marge|délais?|limite|jusqu'?\p{L}*|entière?|journée|jours?|reven\p{L}+|retour\p{L}*|rentr\p{L}+`),
  entry: claim(raw`visas?|passeports?|frontières?|douanes?|immigration|permis|permission|permett\p{L}+|permet|autoris\p{L}+|entrer|entrez|entrée|formalités?`),
  leaving: claim(raw`sort(?:ir|ez|ie|ies|e|ons)?|quitt\p{L}+|dehors|extérieur\p{L}*|villes?|centre|quartiers?|explor\p{L}+|visit\p{L}+|touris\p{L}+|découvr\p{L}+|découvertes?|promen\p{L}+|balad\p{L}+|excursions?|taxis?|uber|grab|bus|trains?|métro|navettes?|voiture|musées?|temples?|plages?|marchés?|parcs?|allez|allons|partez|partir`),
  safe: claim(raw`s\u00FBr(?:e|s|es|ement)?|sécurité|sécurisée?s?|risqu\p{L}+|danger\p{L}*|inquiét\p{L}+|inquiet|inquiète|soucis?|problèmes?|garanti\p{L}*|certaine?s?|certainement|assurée?s?|rassur\p{L}+|craintes?|craign\p{L}+`),
  operations: claim(raw`sécurité|contrôles?|portes?|embarqu\p{L}+|vols?|avions?|décoll\p{L}+|atterri\p{L}+|retard\p{L}*|annul\p{L}+|files?|queues?|attentes?|attend\p{L}*|bondée?s?|pleine?s?|vides?|foule|ouvert\p{L}*|ouvr\p{L}+|ferm\u00E9\p{L}*|ferm(?:e|er|ent)|enregistrement|correspondances?`),
};

/**
 * A question about leaving, for layoverQuestionScope.ts, whose words for the lounge and the gate are English: "¿Puedo salir
 * del lounge a la ciudad?". Like its other lists this one fails towards the certified answer. It is asked only of a
 * sentence that is not English, whose "fitness centre" is no city centre.
 */
export const LEAVING_IN_ROMANCE = wholeWords(raw`salir|salgo|salimos|saliendo|salga|sal|conocer|tiempo (?:de|a|para) (?:ver|ir|dar)|afuera|fuera|ciudad|al centro|(?:el|del) centro|casco antiguo|explor\p{L}+|visit\p{L}+|pase(?:ar|o|os|ito)|turis\p{L}+|excursión|coche|carro|autobús|tren|museos?|templos?|playas?|mercados?|parques?|iglesias?|catedral|visas?|visados?|aduanas?|inmigración|migración|cerca del aeropuerto|(?:ir|voy|vamos|llegar|llego) (?:a la|al|a un|a una|a) (?!(?:baño|puerta|sala|lounge|gate|zona|tienda|restaurante|ducha)s?(?!\p{L}))\p{L}+|sair|saio|saímos|saindo|conhecer|tempo (?:de|para|pra) (?:ver|ir|dar)|fora|cidade|(?:ao|no|o|do) centro|pass(?:ear|eio|eios)|ônibus|trem|metrô|museus?|praias?|igrejas?|vistos?|alfândega|imigração|perto do aeroporto|(?:ir|vou|vamos|chegar|chego) (?:à|ao|até|para|pra|a) (?!(?:banheiro|portão|sala|lounge|gate|loja|restaurante|ducha)s?(?!\p{L}))\p{L}+|sort(?:ir|ie|ies|ons|ez|ant)|quitter|rejoindre|temps (?:de |d')(?:voir|aller|faire)|dehors|ville|centre-ville|(?:au|le|du) centre|découvrir|promen\p{L}+|balad\p{L}+|touris\p{L}+|voiture|métro|musées?|plages?|marchés?|parcs?|églises?|cathédrale|douanes?|frontière|près de l'aéroport|(?:aller|vais|allons|va) (?:à la|à l'|au|en|dans|chez) ?(?!(?:toilettes|porte|salon|lounge|gate|boutique|restaurant|douche)s?(?!\p{L}))\p{L}+`);
/** Words that open a second clause, beside those layoverQuestionScope.ts knows already. */
export const THEN_IN_ROMANCE = wholeWords("pero|después|antes|entonces|además|mas|mais|depois|então|também|ensuite|avant|après|aussi|donc");

// ── The admitted words ───────────────────────────────────────────────────────

/** An entry with "*" stands for the word and its plural, one with "%" for the four forms of an adjective. */
function written(text: string, language: "es" | "pt" | "fr"): string[] {
  const plural = (word: string) => [word, /[sxz]$/.test(word) ? word : language === "fr" || /[aeiouáéíóúãõê]$/.test(word) ? `${word}s` : `${word}es`];
  return text.split(/[\n,]/).map((entry) => entry.trim()).filter(Boolean).flatMap((entry) => {
    const word = entry.slice(0, -1);
    if (entry.endsWith("*")) return plural(word);
    if (!entry.endsWith("%")) return [entry];
    if (language === "fr") return [word, `${word}e`, ...(word.endsWith("s") ? [] : [`${word}s`]), `${word}es`];
    return ["o", "a", "os", "as"].map((ending) => word.slice(0, -1) + ending);
  });
}

export const SPANISH_NOUNS: ReadonlySet<string> = new Set(written(`
comida*, plato*, platillo*, bocado*, aperitivo*, bebida*, café*, té*, zumo*, jugo*, batido*, cerveza*, vino*, cóctel, cócteles, leche, postre*, dulce*, helado*, pastel, pasteles, tarta*, pan, panes, bollería, galleta*, chocolate*, fruta*, sándwich, sándwiches, bocadillo*, hamburguesa*, pizza*, ensalada*
sopa*, caldo*, fideos, ramen, sushi, arroz, dumplings, empanadilla*, pasta, sabor, sabores, aroma*, cocina*, menú, menús, restaurante*, cafetería*, bar, bares, panadería*, sala vip, salas vip, tienda*, librería*, libro*, revista*, regalo*, recuerdo*, spa, masaje*, ducha*, siesta*, sueño, música, arte, galería*
asiento*, sillón, sillones, silla*, rincón, rincones, lugar, lugares, sitio*, espacio*, opción, opciones, idea*, experiencia*, elección, elecciones, propuesta*, pausa*, descanso*, compras, capricho*
`, "es"));
export const SPANISH_ADMITTED: ReadonlySet<string> = new Set([...SPANISH_NOUNS, ...written(`
el, la, los, las, lo, al, del, un, una, unos, unas, y, e, o, u, pero, si, porque, aunque, también, solo, sólo, muy, más, menos, tan, algo, algún, alguna, algunos, algunas, cada, otro%, este, esta, esto, estos, estas, ese, esa, eso, esos, esas, aquí, yo, tú, te, ti, me, mí, nos, se, le, tu, tus, mi, mis, su, sus, nuestro%
es, son, era, sea, sería, está, están, ser, de, con, para, por, en, sin, entre, como, según, a, que, quien, no, ni, quizás, quizá, tal vez, parece, parecen, suena, suenan, especialmente, sobre todo, simplemente, realmente, en lugar de, en vez de, tanto como, ambos, ambas
gusta, gustan, gustaría, gustará, gustarán, encanta, encantan, encantará, encantarán, apetece, apetecen, prefieres, quieres, deseas, buscas, disfruta, disfrutar, disfrutas, disfrutes, prueba, probar, pruebes, elige, elegir, escoge, considera, piensa, sugiero, propongo, ofrece, ofrecen, sirve, sirven, combina, combinan, acompaña, acompañado%, aporta, aportan, da, dan, comparte, compartir, compara, comparar
relájate, relajarte, relajarse, relaja, descansa, descansar, recarga, recargar, reponer, refresca, refrescarte, come, comer, bebe, beber, toma, tomar, saborea, saborear, degusta, degustar, lee, leer, siéntate, sentarte, escucha, escuchar, compra, comprar, mira, mirar, hojea, hojear, date un capricho, darte un capricho, regálate, mimarte
rico%, delicioso%, sabroso%, bueno%, buen, excelente*, estupendo%, fantástico%, maravilloso%, perfecto%, ideal, ideales, genial, geniales, mejor, mejores, fresco%, caliente*, cálido%, templado%, frío%, helado%, dulce*, salado%, picante*, ácido%, amargo%, intenso%, suave*, cremoso%, crujiente*, ligero%, contundente*, reconfortante*, saludable*, aromático%
sencillo%, clásico%, moderno%, único%, especial, especiales, variado%, diverso%, cómodo%, confortable*, acogedor, acogedora, acogedores, acogedoras, agradable*, tranquilo%, silencioso%, relajado%, relajante*, refrescante*, elegante*, bonito%, precioso%, divertido%, interesante*, pequeño%, grande*, gran, distinto%, diferente*, personal, personales, propio%, favorito%, preferido%, casero%, artesanal, artesanales
energía*, humor, ánimo, gusto*, preferencia*, interés, intereses, estilo*, ambiente*, comodidad, calidad, variedad, taza*, copa*, vaso*, tazón, tazones, cuenco*, porción, porciones, escala, durante la escala, durante tu escala, hola, gracias
`, "es")]);

export const PORTUGUESE_NOUNS: ReadonlySet<string> = new Set(written(`
comida*, prato*, petisco*, lanche*, bebida*, café*, chá*, suco*, vitamina*, cerveja*, vinho*, coquetel, coquetéis, drinque*, leite, sobremesa*, doce*, sorvete*, bolo*, torta*, pão, pães, pão de queijo, biscoito*, chocolate*, fruta*, sanduíche*, hambúrguer, hambúrgueres, pizza*, salada*, salgado*
sopa*, caldo*, macarrão, massa*, lámen, ramen, sushi, arroz, dumplings, sabor, sabores, aroma*, culinária*, cozinha*, cardápio*, menu*, restaurante*, cafeteria*, bar, bares, padaria*, sala vip, salas vip, lounge*, loja*, livraria*, livro*, revista*, presente*, lembrança*, lembrancinha*, spa, massagem, massagens, ducha*, banho*, soneca*, cochilo*, sono, música, arte, galeria*
assento*, poltrona*, cadeira*, cantinho*, canto*, lugar, lugares, espaço*, opção, opções, ideia*, experiência*, escolha*, sugestão, sugestões, pausa*, descanso*, compras, agrado*
`, "pt"));
export const PORTUGUESE_ADMITTED: ReadonlySet<string> = new Set([...PORTUGUESE_NOUNS, ...written(`
o, a, os, as, ao, aos, do, da, dos, das, no, na, nos, nas, um, uma, uns, umas, num, numa, e, ou, mas, se, porque, embora, também, só, apenas, muito, muita, mais, menos, tão, algo, algum, alguma, alguns, algumas, cada, outro%, este, esta, isto, estes, estas, esse, essa, isso, esses, essas, aqui, eu, você, te, me, mim, nós, lhe, seu, sua, seus, suas, meu, minha, nosso%
é, são, era, seja, seria, está, estão, ser, de, com, para, por, pelo, pela, em, sem, entre, como, conforme, que, quem, não, nem, talvez, quem sabe, parece, parecem, soa, soam, especialmente, principalmente, simplesmente, realmente, no lugar de, em vez de, tanto quanto, ambos, ambas
gosta, gostar, gosto, gostaria, adora, adorar, agrada, agradam, prefere, quer, quiser, deseja, procura, aproveite, aproveitar, prove, provar, experimente, experimentar, escolha, escolher, considere, pense, sugiro, proponho, oferece, oferecem, serve, servem, combina, combinam, acompanha, acompanhado%, traz, trazem, compartilhe, compartilhar, compare, comparar
relaxe, relaxar, descanse, descansar, recarregue, recarregar, repor, refresque, refrescar, coma, comer, beba, beber, tome, tomar, saboreie, saborear, deguste, degustar, leia, ler, sente-se, sentar, ouça, ouvir, compre, comprar, veja, ver, folheie, folhear, mime-se, presenteie-se
gostoso%, delicioso%, saboroso%, bom, boa, bons, boas, ótimo%, excelente*, fantástico%, maravilhoso%, perfeito%, ideal, ideais, melhor, melhores, fresco%, quente*, morno%, frio%, gelado%, doce*, salgado%, picante*, ácido%, amargo%, intenso%, suave*, cremoso%, crocante*, leve*, reforçado%, reconfortante*, saudável, saudáveis, aromático%, encorpado%
simples, clássico%, moderno%, único%, especial, especiais, variado%, diverso%, confortável, confortáveis, aconchegante*, agradável, agradáveis, tranquilo%, silencioso%, relaxado%, relaxante*, refrescante*, elegante*, bonito%, lindo%, divertido%, interessante*, pequeno%, grande*, diferente*, pessoal, pessoais, próprio%, favorito%, preferido%, caseiro%, artesanal, artesanais
energia*, humor, ânimo, paladar, preferência*, interesse*, estilo*, ambiente*, clima, conforto, qualidade, variedade, xícara*, taça*, copo*, tigela*, porção, porções, escala, durante a escala, durante sua escala, olá, oi, obrigado, obrigada
`, "pt")]);

export const FRENCH_NOUNS: ReadonlySet<string> = new Set(written(`
repas, plat*, en-cas, snack*, bouchée*, boisson*, café*, thé*, jus, smoothie*, bière*, vin*, cocktail*, lait, dessert*, douceur*, sucrerie*, glace*, gâteau, gâteaux, tarte*, pain*, viennoiserie*, pâtisserie*, biscuit*, chocolat*, fruit*, sandwich, sandwichs, burger*, pizza*, salade*
soupe*, bouillon*, nouilles, ramen, sushi, sushis, riz, raviolis, pâtes, saveur*, arôme*, goût*, cuisine*, menu*, restaurant*, bar*, boulangerie*, salon*, boutique*, librairie*, livre*, magazine*, cadeau, cadeaux, souvenir*, spa, massage*, douche*, sieste*, sommeil, musique*, art, galerie*
siège*, fauteuil*, chaise*, coin*, endroit*, espace*, option*, idée*, expérience*, choix, suggestion*, pause*, repos, shopping
`, "fr"));
export const FRENCH_ADMITTED: ReadonlySet<string> = new Set([...FRENCH_NOUNS, ...written(`
le, la, les, l', au, aux, du, des, de, d', un, une, et, ou, mais, si, s', car, parce que, parce qu', bien que, aussi, seulement, juste, très, plus, moins, plutôt, quelque chose, quelques, chaque, autre*, ce, c', cet, cette, ces, cela, ça, ici, je, j', vous, me, m', nous, se, votre, vos, mon, ma, mes, notre, nos, son, sa, ses, leur, leurs, il, elle, ils, elles, on
est, sont, soit, serait, être, avec, pour, par, en, dans, sans, sur, entre, comme, selon, à, que, qu', qui, ne, n', pas, ni, peut-être, semble, semblent, surtout, simplement, vraiment, particulièrement, au lieu de, au lieu d', plutôt que, les deux
aimez, aimer, aime, aimeriez, adorez, adorer, plaît, plaisent, plaira, plairont, préférez, voulez, souhaitez, cherchez, envie, profitez, profiter, savourez, savourer, dégustez, déguster, goûtez, goûter, essayez, essayer, choisissez, choisir, pensez, suggère, propose, proposent, offre, offrent, sert, servent, accompagne, accompagné%, apporte, apportent, partagez, partager, comparez, comparer, régalez-vous
détendez-vous, détendre, vous détendre, reposez-vous, reposer, vous reposer, rechargez, recharger, ressourcer, vous ressourcer, rafraîchir, vous rafraîchir, mangez, manger, buvez, boire, prenez, prendre, lisez, lire, asseyez-vous, asseoir, écoutez, écouter, achetez, acheter, regardez, regarder, feuilletez, feuilleter, faites-vous plaisir, vous faire plaisir
bon, bonne, bons, bonnes, délicieux, délicieuse, délicieuses, savoureux, savoureuse, savoureuses, excellent%, fantastique*, merveilleux, merveilleuse, merveilleuses, parfait%, idéal, idéale, idéales, meilleur%, frais, fraîche, fraîches, chaud%, tiède*, froid%, glacé%, sucré%, salé%, épicé%, relevé%, acidulé%, amer, amère, intense*, doux, douce, douces, onctueux, onctueuse, crémeux, crémeuse, croustillant%, léger, légère, légers, légères, copieux, copieuse, réconfortant%, sain%, parfumé%, riche*
simple*, classique*, moderne*, unique*, spécial, spéciale, spéciales, varié%, divers, diverse, diverses, confortable*, chaleureux, chaleureuse, chaleureuses, agréable*, calme*, tranquille*, silencieux, silencieuse, relaxant%, rafraîchissant%, élégant%, joli%, beau, belle, belles, beaux, amusant%, intéressant%, petit%, grand%, différent%, personnel, personnelle, personnels, personnelles, favori, favorite, favoris, favorites, préféré%, maison, artisanal, artisanale, original, originale, originales
énergie*, humeur*, envies, préférence*, intérêt*, style*, ambiance*, confort, qualité*, variété*, tasse*, verre*, bol*, part*, escale, pendant votre escale, pendant l'escale, bonjour, merci
`, "fr")].map((word) => word.replace(/'(?=\p{L})/gu, "' ")));
