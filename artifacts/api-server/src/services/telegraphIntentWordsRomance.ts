/**
 * What people write in Spanish, Portuguese and French when they plan something together, for telegraphIntentWords.ts.
 *
 * As there, a phrase stands here only when it hardly means anything else: "nos vemos mañana" and "on se voit demain" say
 * goodbye, "quedamos en que" sums up, "no sé qué hacer" may be about a sorrow. Whole words, with or without their accents
 * (compass/writtenForms.ts). The three languages share a list for each intent: people mix them, and a phrase is written
 * out far enough to belong to one of them.
 */
import type { IntentType } from "./telegraphIntent.js";

type Phrases = Partial<Record<IntentType, readonly string[]>>;
const raw = String.raw;

const ES_DAY = "(?:hoy|mañana|esta (?:noche|tarde|semana)|este (?:finde|fin de semana|sábado|domingo|viernes)|el (?:lunes|martes|miércoles|jueves|viernes|sábado|domingo|finde|fin de semana))";
const PT_DAY = "(?:hoje|amanhã|(?:hoje )?à noite|esta (?:noite|tarde|semana)|(?:neste |no )?(?:fim de semana|fds)|(?:na |no |nesta |neste )?(?:segunda|terça|quarta|quinta|sexta|sábado|domingo))";
const FR_DAY = "(?:aujourd'hui|demain|ce (?:soir|week-end|midi)|cet après-midi|(?:lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche)(?: soir)?)";
/** Up to so many letters of one sentence between two words. */
const near = (count: number) => `[^.!?\\n]{0,${count}}?`;
const AT_END = raw`(?=\s*(?:\?|$))`;
const FACILITY = "(?:cajero|farmacia|supermercado|lavandería|casa de cambio|baño|baños|hospital|parada|estación|caixa eletrônico|farmácia|lavanderia|casa de câmbio|banheiro|hospital|ponto de ônibus|distributeur|pharmacie|supermarché|laverie|bureau de change|toilettes|hôpital|arrêt de bus|gare)";

export const ROMANCE: Phrases = {
  create_meetup: [
    raw`(?:quedamos|nos juntamos|nos reunimos|salimos)(?: todos| juntos)?(?= (?:${ES_DAY}|para))`, "(?:queréis|quieres|quieren|podemos|vamos a|podríamos) (?:quedar|juntar(?:nos|se)|reunir(?:nos|se)|vernos)", "(?:hay que|tenemos que|deberíamos) (?:quedar|juntarnos|vernos)", "juntémonos", "(?:hacemos|organizamos|montamos) una (?:quedada|juntada)",
    raw`(?:vamos|bora|podemos|quer(?:em)?|vocês querem) (?:nos encontrar|se encontrar|se reunir|nos reunir|nos ver|marcar (?:um encontro|algo|de sair))`, raw`(?:a gente se encontra|nos encontramos)(?= ${PT_DAY})`, raw`(?:vamos|bora) sair(?: todos| juntos)?(?= ${PT_DAY}|${AT_END})`,
    raw`on se (?:retrouve|rejoint)(?= (?:${FR_DAY}|où|à (?!quel)|au|devant))`, raw`on se voit(?: tous)? ${FR_DAY}(?=\s*\?)`, raw`(?:si on|on pourrait|on devrait|il faut qu'on) (?:se )?(?:retrouv|voi|voy|rejoign)\p{L}*`, raw`on (?:sort|fait une sortie)(?: ensemble| tous)? ${FR_DAY}`, "organis(?:er|ons|e) une sortie",
  ],
  time_poll: [
    raw`(?:a qué hora|qué día|cuándo) (?:quedamos|nos vemos|nos juntamos|nos reunimos|salimos|(?:os|les|te) (?:viene|queda|va) (?:bien|mejor)|vamos)`, raw`(?:votamos|votar|elegimos|elijamos|decidimos) (?:la |una )?(?:hora|fecha|el día|un día)`, raw`qué hora (?:os|les|te) (?:viene|queda|va) (?:bien|mejor)`,
    raw`(?:que horas|a que horas|que dia|quando) (?:a gente se encontra|nos encontramos|a gente sai|a gente vai|saímos|vamos|fica bom|fica melhor|é melhor|vocês podem|dá para vocês|dá pra vocês)`, raw`(?:votar|votação|escolher|decidir|marcar) (?:o |a |um |uma )?(?:horário|hora|data|dia)`,
    raw`(?:à quelle heure|quel jour|quand)(?: est-ce qu'| )?(?:on se (?:retrouve|rejoint|voit)|on part|on y va|(?:vous|te|t')(?: )?arrange|ça (?:vous|te) (?:va|arrange))`, raw`on (?:se (?:retrouve|rejoint|voit)|part|y va) (?:à quelle heure|quel jour|quand)`, raw`(?:voter|on vote|choisir|choisissons|on choisit) (?:pour )?(?:l'heure|la date|une date|le jour|un créneau)`,
  ],
  availability_match: [
    raw`(?:estás|estáis|alguien está|quién está|(?<!(?:mesas?|habitaciones|sitios|asientos|taxis|bicis) )están) (?:libres?|disponibles?)(?= (?:${ES_DAY}|para)|${AT_END})`, raw`(?:tienes|tenéis|tienen) (?:tiempo|un rato)(?= ${ES_DAY}|${AT_END})`, raw`cuándo (?:estás|estáis|están) libres?`, raw`qué días (?:puedes|podéis|pueden|tienes|os|les|te)`, raw`quién puede ${ES_DAY}`,
    raw`(?:você|vocês|cê|cês|alguém|quem|todo mundo)(?: aí)? (?:está|estão|tá|tão|vai estar) (?:livres?|disponíve(?:l|is)|de boa)`, raw`(?:tem|têm) (?:um )?tempo(?= ${PT_DAY})`, raw`que dias? (?:vocês|você|cês) (?:podem?|estão|está)`, raw`quem (?:pode|consegue|topa) ${PT_DAY}`,
    raw`(?:tu es|t'es|vous êtes|êtes-vous|es-tu|qui est|quelqu'un est|tout le monde est) (?:libres?|dispos?|disponibles?)`, raw`(?:tu as|vous avez|as-tu|avez-vous) (?:du temps|un moment)(?= ${FR_DAY}|${AT_END})`, "(?:vos|tes) (?:dispos|disponibilités)", raw`quels jours (?:vous|tu|êtes|es)`,
  ],
  add_to_plan: [
    raw`(?:añád|agrég|inclú)\p{L}* (?:\S+ ){0,4}?(?:al|en el|a nuestro|en nuestro|a la) (?:plan|itinerario|viaje|ruta)`, raw`(?:lo|la|los|las) (?:añadimos|agregamos|metemos|ponemos) (?:al|en el) (?:plan|itinerario|viaje)`, raw`(?:poner|meter)l[oa]s? en el (?:plan|itinerario|viaje)`, raw`(?:reservemos|reservamos|vamos a reservar) (?:este|esta|esto|ese|esa|eso)`, "(?:lo|la) reservamos",
    raw`(?:adicion|acrescent|inclu|coloc|bot)\p{L}* (?:\S+ ){0,4}?(?:ao|no|na|à) (?:plano|roteiro|viagem|programação|itinerário)`, raw`(?:vamos|bora) reservar (?:este|esta|isto|esse|essa|isso)`,
    raw`(?:ajout|rajout|inclu)\p{L}*(?:-l[ea]s?|-y|-ça)? (?:\S+ ){0,4}?(?:au|dans le|à notre|dans notre|à l'|dans l') ?(?:programme|planning|voyage|itinéraire|plan)`, raw`(?:on|si on) (?:le |la |l')?(?:met|mettait) (?:\S+ ){0,2}?(?:au|dans le) (?:programme|planning)`, raw`on réserve (?:ce|cette|ça|cet)`,
  ],
  food: [
    raw`(?:dónde|qué) (?:comemos|cenamos|almorzamos|desayunamos|(?:vamos a |podemos |se puede )?(?:comer|cenar|almorzar|desayunar))`, raw`(?:vamos|salimos|quedamos) (?:a|para) (?:comer|cenar|almorzar|desayunar|tapear)(?= (?:algo|juntos|fuera|en|por|al|${ES_DAY})|${AT_END})`, raw`(?:tengo|tenemos) (?:mucha |muchísima |un |un poco de )?hambre`, "(?:muero|morimos|muerto|muerta) de hambre",
    raw`(?:buen|buenos|algún|qué) restaurantes?`, raw`restaurantes? (?:bueno|buenos|rico|ricos|barato|baratos|cerca|por aquí|recomendad\p{L}+)`, raw`(?:sitio|lugar|sitios|lugares) ${near(12)} ?para (?:comer|cenar|almorzar|desayunar)`, "comida (?:callejera|típica|rica)",
    raw`(?:onde|o que) (?:comemos|jantamos|almoçamos|(?:a gente |nós )?(?:vai |vamos |podemos )?(?:comer|jantar|almoçar)|a gente (?:come|janta|almoça))`, raw`(?:vamos|bora) (?:comer|jantar|almoçar|lanchar)(?= (?:algo|alguma|juntos|fora|em|no|na|${PT_DAY})|${AT_END})`, raw`(?:estou|tô|to|estamos|tamo) (?:com (?:muita |uma )?|morrendo de |morto de |morta de )fome`, "morro de fome",
    raw`(?:bom|bons|algum|que) restaurantes?`, raw`restaurantes? (?:bom|bons|legal|legais|perto|por aqui)`, raw`(?:lugar|lugares) ${near(12)} ?(?:para|pra) (?:comer|jantar|almoçar)`, "comida de rua",
    raw`(?:où|quoi|qu'est-ce qu')(?: est-ce qu'| )?(?:on (?:mange|dîne|déjeune)|manger|dîner|déjeuner)`, raw`on (?:mange|dîne|déjeune|petit-déjeune) (?:où|quoi|ensemble|dehors|à quelle heure|${FR_DAY})`, raw`(?:aller|on va|si on allait|allons|sortir) (?:manger|dîner|déjeuner|bruncher)(?= (?:quelque|un|une|ensemble|dehors|au|à|dans|${FR_DAY})|${AT_END})`,
    raw`(?:j'ai|on a|nous avons) (?:trop |très |super |hyper |vachement |une )?faim(?! de loup de)`, "(?:je |on )?(?:meurs|meurt|crève) de faim", raw`(?:bons?|quel|petits?) (?:restos?|restaurants?)`, raw`(?:restos?|restaurants?) (?:sympas?|pas chers?|dans le coin|près d'ici|à proximité|à conseiller)`, raw`(?:endroit|endroits|adresse|adresses) ${near(12)} ?pour (?:manger|dîner|déjeuner)`,
  ],
  nightlife: [
    raw`(?:salir|salimos|salgamos|vamos|ir) de (?:fiesta|copas|bares|marcha|cañas|rumba|antro|tragos)`, raw`(?:ir|vamos|vayamos) a (?:un bar|una discoteca|la discoteca|un antro|una disco|un club)`, raw`(?:tomar|tomamos|tomemos|tomarnos) (?:algo|una copa|unas copas|una caña|unas cañas|una cerveza|unas cervezas|un trago|unos tragos|unas? birras?|unas? chelas?)`, "vida nocturna", "discotecas?", raw`(?:buenos|algún|qué) bar(?:es)?`,
    "vida noturna", raw`(?:ir|vamos|bora) (?:para |pra )?(?:a |uma |na |numa |à )?balada`, raw`(?:tomar|beber) (?:uma cerveja|umas cervejas|umas|uma gelada|um chope|uns drinks|um drink|um drinque|uns drinques|uma caipirinha)`, raw`(?:ir|vamos|bora) (?:a um|ao|no|num|em um|pro|para um|pra um) (?:bar|barzinho|boteco|clube noturno)`, raw`(?:bons bares|algum bar(?:zinho)?|que bar|um barzinho)`,
    "vie nocturne", "boîtes? de nuit", raw`(?:sortir|aller|on va|allons|on sort) en boîte`, raw`(?:boire|prendre|prend|boit) (?:un verre|un coup|une bière|des bières|un cocktail|des cocktails|l'apéro|un pot)`, raw`(?:bons?|quel|petits?) bars?`, raw`bars? (?:sympas?|à cocktails|rooftop|dans le coin)`, "tournée des bars", raw`(?:faire|fait) (?:l'apéro|la fête (?:${FR_DAY}|ensemble))`,
  ],
  beach: [
    raw`(?:ir|vamos|vayamos|vámonos|bajamos) (?:a |para )la playa`, "día de playa", raw`(?:mejores|mejor|buenas|qué) playas?`, raw`playas? (?:bonitas?|tranquilas?|cerca|por aquí)`, raw`(?:hacer|ir a hacer) (?:snorkel|esnórquel|surf|buceo)`, "bucear", raw`(?:ir|vamos) a nadar`, raw`(?:tour|excursión|paseo) ${near(12)} ?(?:las|a las|por las) islas`,
    raw`(?:ir|vamos|bora) (?:à|a|para a|pra|na) praia`, "dia de praia", raw`(?:melhores|melhor|que) praias?`, raw`praias? (?:bonitas?|tranquilas?|perto|por aqui)`, raw`(?:fazer|ir fazer) (?:snorkel|mergulho|surfe)`, raw`(?:ir|vamos|bora) (?:mergulhar|nadar|surfar)`, raw`(?:passeio|tour) ${near(12)} ?(?:pelas|às|das) ilhas`,
    raw`(?:aller|on va|allons|on irait|si on allait) à la plage`, "journée (?:à la )?plage", raw`(?:meilleures|belles|jolies|quelle|quelles) plages?`, raw`faire (?:du snorkeling|du surf|de la plongée|du palmes-masque-tuba)`, raw`(?:aller|on va|allons) (?:nager|se baigner)`, raw`(?:tour|excursion) des îles`,
  ],
  attraction: [
    raw`(?<!(?:no sé|no sabe|no sabemos|no sabía|no supe|sin saber) )qué (?:podemos |puedo |se puede |hay que |podríamos )?(?:hacer|ver|visitar)(?= (?:en|por|aquí|allí|allá|${ES_DAY})|${AT_END})`, raw`qué hacemos (?:en \p{L}+|aquí|allí|${ES_DAY})`, raw`qué hay (?:para|que) (?:ver|hacer|visitar)`, raw`cosas (?:que|para) (?:hacer|ver)`, raw`(?:visitar|visitamos|visitemos) (?:el|la|los|las|un|una|algún) \p{L}+`, raw`(?:ir|vamos) (?:al|a la|a un|a una) (?:museo|templo|pagoda|palacio|catedral|casco antiguo)`, raw`(?:lugares|sitios|puntos) (?:turísticos|que visitar|para visitar|de interés)`,
    raw`(?<!(?:não sei|não sabe|não sabia|sem saber|não sabemos|nem sei) )o que (?:podemos |posso |dá (?:para|pra) |tem (?:para|pra) |há para |dá )?(?:fazer|ver|visitar)(?= (?:em|no|na|aqui|lá|por|${PT_DAY})|${AT_END})`, raw`o que (?:a gente faz|vamos fazer|fazemos) (?:em \p{L}+|aqui|lá|${PT_DAY})`, raw`coisas? (?:para|pra) (?:fazer|ver)`, raw`(?:ir|vamos|bora) (?:ao|à|no|na|a um|visitar o|visitar a) (?:museu|templo|pagode|palácio|catedral|centro histórico)`, raw`(?:lugares|pontos|atrações) (?:turísticos|turísticas|(?:para|pra) visitar)`,
    raw`(?<!(?:sais|sait|savait|savais|sachant) (?:pas|plus|pas trop) )(?:quoi|que) (?:faire|voir|visiter)(?= (?:à|en|au|aux|ici|là-bas|dans|${FR_DAY})|${AT_END})`, raw`(?:qu'est-ce qu')?on (?:fait|visite|voit) quoi (?:à \p{L}+|ici|là-bas|${FR_DAY})`, raw`qu'est-ce qu'on (?:fait|visite|peut faire|peut voir) (?:à \p{L}+|ici|là-bas|${FR_DAY})`, raw`(?:qu'y a-t-il|il y a quoi|qu'est-ce qu'il y a) à (?:voir|faire|visiter)`, raw`(?:choses|trucs|endroits|lieux) à (?:voir|faire|visiter)`,
    raw`(?:visiter|on visite|visitons|aller (?:au|à la|voir le|voir la)|on va (?:au|à la|voir le|voir la)) (?:le |la |les |un |une )?(?:musée|temple|pagode|palais|cathédrale|vieille ville|citadelle)`, "sites? touristiques?", "incontournables",
  ],
  transport: [
    raw`cómo (?:llegamos|llego|llegar|se llega|vamos|voy|ir|se va|podemos (?:ir|llegar)|puedo (?:ir|llegar)) (?:al?|hasta|desde|allí|allá|de)`, raw`cómo (?:llegamos|llego|se llega)${AT_END}`, raw`(?:pedir|pedimos|pillar|tomar|reservar|reservamos|llamar|alquilar|alquilamos|rentar|rentamos) (?:un |una |el )?(?:taxi|uber|grab|coche|auto|carro|moto|motos|autobús|bus|tren|bicis?)`,
    raw`(?:comprar|compramos|reservar|reservamos|sacar) ${near(6)} ?(?:vuelos?|(?:billetes?|boletos?|pasajes?) (?:de|del|para el) (?:avión|tren|bus|autobús|ferry))`, "a qué distancia", "qué tan lejos", raw`(?:está|queda) (?:muy )?lejos${AT_END}`, raw`traslado (?:al|del|desde el) aeropuerto`, raw`qué (?:autobús|bus|tren|línea)`,
    raw`como (?:chegamos|chego|chegar|se chega|vamos|vou|ir|a gente (?:vai|chega)|(?:faço|faz) (?:para|pra) (?:ir|chegar)) (?:a|à|ao|até|no|na|em|do|da|lá|pro|pra|para)`, raw`como (?:chegamos|chego|se chega|a gente chega)${AT_END}`, raw`(?:pedir|pegar|chamar|reservar|alugar) (?:um |uma |o )?(?:táxi|uber|grab|carro|moto|ônibus|trem|metrô|bicicleta|bike)`,
    raw`(?:comprar|reservar) ${near(6)} ?passage(?:m|ns)`, raw`(?:qual (?:é )?a distância|a que distância|quão longe)`, raw`(?:é|fica) (?:muito )?longe${AT_END}`, raw`(?:traslado|transfer) (?:do|para o|pro|ao) aeroporto`, raw`que (?:ônibus|trem|linha)`,
    raw`comment (?:on va|aller|on y va|y aller|on se rend|se rendre|on rejoint|rejoindre|je vais|on fait pour aller) ?(?:à|au|aux|en|de|du|jusqu'|là-bas|le|la|l')`, raw`comment (?:on y va|y aller)`, raw`(?:prendre|on prend|commander|réserver|appeler|louer|on loue) (?:un |une |le |des )?(?:taxi|uber|grab|vtc|scooters?|voiture|moto|vélos?|bus|train|métro)`,
    raw`(?:acheter|réserver|prendre) ${near(6)} ?(?:billets? (?:d'avion|de train|de bus|de ferry)|vols?)`, "à quelle distance", raw`c'est loin${AT_END}`, raw`(?:navette|transfert) ${near(6)} ?(?:l'aéroport|aéroport)`, raw`quel (?:bus|train|métro)`,
  ],
  layover_activity: [
    raw`(?:tengo|tenemos|hago|hacemos|mi|nuestra|durante la|una) (?:larga )?escala (?:en|de \d+|de \p{L}+ horas|larga)`, raw`escala de \d+ ?(?:h|horas) en`, raw`vuelo (?:con|de) (?:escala|conexión)`, raw`(?:puedo|podemos|se puede|da tiempo a|da tiempo de|alcanza para) salir del aeropuerto`, raw`(?:\d+|\p{L}+) horas en el aeropuerto`, raw`qué (?:hacer|hago|hacemos) en (?:el|un) aeropuerto`,
    raw`(?:tenho|temos|minha|nossa|durante a|uma) (?:longa )?(?:escala|conexão) (?:em|no aeroporto|longa|de (?:\d+|\p{L}+) ?h(?:oras)? em)`, raw`conexão de (?:\d+|\p{L}+) ?h(?:oras)?`, raw`voo (?:com|de) (?:escala|conexão)`, raw`(?:posso|podemos|dá (?:para|pra)|dá tempo de) sair do aeroporto`, raw`(?:\d+|\p{L}+) horas no aeroporto`, raw`o que (?:fazer|faço|fazemos) no aeroporto`,
    raw`(?:mon|une|notre|l'|longue|pendant l'|cette) ?(?:longue )?escale`, raw`escale (?:de \d+|à|longue)`, raw`(?:vol|heures) de correspondance`, raw`correspondance (?:de \d+ ?h|à (?:l'aéroport|\p{L}+) )`, raw`(?:peut-on|puis-je|on peut|je peux|le temps de|possible de) (?:sortir de|quitter) l'aéroport`, raw`(?:\d+|\p{L}+) ?(?:h|heures) (?:à|dans) l'aéroport`, raw`(?:quoi|que) faire à l'aéroport`,
  ],
  layover_food: [
    raw`(?:comer|cenar|almorzar|desayunar|restaurantes?|comida) ${near(18)} ?(?:en|cerca del|dentro del) (?:el )?aeropuerto`, raw`(?:comer|jantar|almoçar|restaurantes?|comida) ${near(18)} ?(?:no|perto do|dentro do) aeroporto`, raw`(?:manger|dîner|déjeuner|restaurants?|restos?) ${near(18)} ?(?:à|près de|dans|autour de) l'aéroport`,
  ],
  layover_meetup: [
    raw`(?:nos vemos|quedamos|encontrarnos|vernos|nos encontramos|juntarnos) ${near(15)} ?(?:en el|cerca del) aeropuerto`, raw`(?:nos encontramos|nos encontrar|se encontrar|a gente se encontra|nos ver) ${near(15)} ?(?:no|perto do) aeroporto`, raw`(?:on se (?:retrouve|rejoint|voit)|se retrouver|nous retrouver) ${near(15)} ?(?:à|près de) l'aéroport`,
  ],
  find_place: [
    raw`dónde (?:puedo |podemos |se puede |conviene )?(?:comprar|cambiar (?:dinero|euros|dólares|plata)|sacar (?:dinero|plata)|alquilar|rentar|encontrar|conseguir)`, raw`(?:recomiendas?|recomiendan|recomendáis|recomendarme|sugieren) (?:algún|alguna|un|una) (?:buen |buena )?(?:sitio|lugar|café|cafetería|hotel|hostal|bar)`, raw`(?:buen|algún) (?:sitio|lugar) (?:para|cerca)`, raw`a?dónde vamos ${ES_DAY}`, raw`a dónde vamos(?: ${ES_DAY}|${AT_END})`,
    raw`onde (?:posso |podemos |dá (?:para|pra) |a gente pode )?(?:comprar|trocar (?:dinheiro|euros|dólares)|sacar dinheiro|alugar|encontrar|achar)`, raw`(?:recomenda|recomendam|indica|indicam|sugere|sugerem) (?:algum|alguma|um|uma) (?:bom |boa )?(?:lugar|café|cafeteria|hotel|pousada|bar)`, raw`(?:bom|algum) lugar (?:para|pra|perto)`, raw`(?:a?onde|pra onde|para onde) (?:vamos|a gente vai)(?: ${PT_DAY}|${AT_END})`,
    raw`où (?:est-ce qu'on peut |on peut |peut-on |puis-je |je peux )?(?:acheter|changer (?:de l'argent|des euros)|retirer|louer|trouver)`, raw`(?:conseill|recommand)\p{L}* (?:un|une|des) (?:bon |bonne |bons )?(?:endroits?|cafés?|hôtels?|bars?|adresses?)`, raw`(?:bon|un) (?:endroit|coin) (?:pour|sympa)`, raw`(?:où (?:est-ce qu')?on va|on va où)(?: ${FR_DAY}|${AT_END})`,
    raw`(?:dónde (?:está|hay|queda)|onde (?:fica|tem|está)|où (?:est|se trouve|y a-t-il|trouver)|hay|tem|il y a|y a-t-il|y a) (?:el |la |un |una |algún |alguna |o |a |um |uma |algum |alguma |le |une )?${FACILITY}`, raw`${FACILITY} (?:más cercan[oa]|mais próxim[oa]|le plus proche|la plus proche|cerca|perto|dans le coin|près d'ici)`,
  ],
  suggest_activity: [
    raw`alguna (?:idea|sugerencia|recomendación)(?! (?:de|sobre) (?:quién|cuándo|qué|cómo|dónde|cuánto|por qué|si))`, raw`(?:ideas|sugerencias|recomendaciones) (?:para|de sitios|de lugares)`, raw`qué (?:me |nos )?recom(?:iendas?|iendan|endáis)`, "algo (?:divertido|chulo|guay|padre|entretenido) (?:que|para) hacer", "(?:qué|vaya) aburrimiento", raw`(?:me aburro|nos aburrimos|estoy aburrid[oa]|estamos aburridos)`,
    raw`alguma (?:ideia|sugestão|dica|recomendação)(?! (?:de|sobre) (?:quem|quando|onde|como|quanto|por que|se))`, raw`(?:ideias|sugestões|dicas) (?:para|pra|de (?:passeio|lugar|lugares))`, raw`o que (?:você |vocês |cês )?(?:recomendam?|sugerem?|indicam?)`, "algo (?:divertido|legal|diferente) (?:para|pra) fazer", raw`(?:estou|tô|estamos) entediad[oa]s?`, "que tédio",
    raw`(?:des|une|d'autres) (?:idées?|suggestions?|recommandations?|recos?)(?: pour|${AT_END})`, raw`(?:qu'est-ce que (?:tu|vous)|(?:tu|vous)) (?:me |nous )?(?:recommand|conseill|propos)\p{L}+(?: quoi|${AT_END})`, raw`(?:quelque chose|un truc) (?:de |d')?(?:sympa|fun|marrant|cool|drôle) à faire`, raw`(?:on s'ennuie|je m'ennuie)(?! de)`,
  ],
  general_plan: [
    "itinerarios?", raw`(?:cuál|qué) (?:es el|es nuestro) plan`, raw`qué plan(?:es)? (?:hay|tenemos|tenéis|tienen|tienes)`, raw`plan (?:para|del|de) (?:${ES_DAY}|viaje|el viaje|finde|fin de semana)`, raw`(?:hacer|hagamos|hacemos|armar|armamos|organizar|organicemos|organizamos|planear|planeamos|planificar) (?:el |un |nuestro |la )?(?:viaje|plan|itinerario|ruta|excursión|escapada)`,
    raw`roteiro(?! (?:do|de|da) (?:filme|série|cinema|peça|novela|vídeo|podcast))`, "itinerário", raw`qual (?:é )?(?:o|é o nosso) plano`, raw`planos? (?:para|pra|de) (?:${PT_DAY}|viagem|a viagem|o fim de semana)`, raw`(?:fazer|montar|montamos|organizar|planejar|planejamos) (?:a |o |um |uma |nossa |nosso )?(?:viagem|plano|passeio)`,
    "itinéraires?", raw`(?:c'est quoi|quel est) (?:le|notre) (?:plan|programme)`, raw`programme (?:de|du|pour) (?:${FR_DAY}|la journée|voyage|week-end|séjour)`, raw`(?:organis|prépar|planifi)\p{L}+ (?:le |la |notre |un |une )?(?:voyage|séjour|week-end|virée|excursion)`,
  ],
};

// ── What is no plan, in the five languages ───────────────────────────────────

/** A death or a funeral. Somebody who writes "On va au temple pour l'enterrement" is not offered sights. */
const SORROW = /(?<!\p{L})(?:funeral(?:es)?|velorio|entierro|pésame|luto|falleci\p{L}+|murió|enterro|velório|funérailles|obsèques|enterrement|condoléances|décédée?s?|faleceu|morreu)(?!\p{L})|葬式|葬儀|お?通夜(?!料理)|法事|亡くな|ご愁傷|お悔やみ|งานศพ|เผาศพ|เสียชีวิต|เสียใจด้วย|แสดงความเสียใจ/iu;
/** What somebody does not want or cannot do is no plan: "no quiero ir a la playa", "海に行きたくない", "ไม่อยากไปทะเล". */
const REFUSES = /(?<!\p{L})(?:no (?:quiero|queremos|puedo|podemos|voy a|tengo|tenemos|me apetece|nos apetece)|não (?:quero|queremos|posso|podemos|vou|tô|to|estou|estamos|dá)|(?:veux|veut|peux|peut|vais|va|ai|a|voulons|pouvons) (?:pas|plus)|pas envie)(?!\p{L})|たくない(?!\?)|たくありません|行け(?:ない|ません)|ไม่(?:อยาก|ได้|ค่อย|ชอบ|ไป|กิน|ดื่ม|หิว)|ขี้เกียจ/iu;
/** The parts of a message that can hold a plan; none beside a death. */
export function wantedIn(message: string): string {
  if (SORROW.test(message)) return "";
  if (!REFUSES.test(message)) return message;
  return message.split(/(?<=[.,;!?。、\n])|(?<=[\u0E01-\u0E4E]) (?=[\u0E01-\u0E4E])|(?<!\p{L})(?=(?:pero|mas|mais)(?!\p{L}))|(?<=けど、?)/iu).filter((clause) => !REFUSES.test(clause)).join(" ");
}
