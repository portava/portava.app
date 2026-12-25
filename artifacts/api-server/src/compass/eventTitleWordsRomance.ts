/**
 * The words of eventTitleWords.ts in Spanish, Portuguese and French. The three share many words, so a category has one
 * list: a word counts once, whichever of them it is. English words of routes/compass.ts are not repeated ("festival").
 *
 * An accent decides where the bare word is another one: "marché" is a market and "marche" a walk, "thé" is tea and "the"
 * is English. Those are written as \u00E9, which writtenForms.ts does not make optional.
 */
import { isRomance, looksEnglish, plainLatin, wholeWords } from "./writtenForms.js";

const WORDS: Record<string, string> = {
  "Hiking": "senderismo|caminatas?|excursión|excursiones|montañas?|cascadas?|cumbre|acampada|acampar|trilhas?|caminhadas?|montanhas?|cachoeiras?|acampamento|randonnées?|randos?|montagnes?|cascades?|sommet|camping|bivouac",
  "Beach & Water": "playas?|mar|nadar|natación|buceo|bucear|esnórquel|islas?|barco|velero|crucero|kayak|praias?|mergulho|mergulhar|ilhas?|natação|caiaque|lancha|cruzeiro|plages?|mer(?!\\.)|nager|natation|baignade|plongée|îles?|bateau|voilier|croisière",
  "Food & Drinks": "cenas?|cenar|almuerzos?|almorzar|comidas?|comer|desayunos?|desayunar|tapas?|gastronom[a-z]+|gastronomía|restaurantes|caf\\u00E9s?|t\\u00E9|vinos?|cervezas?|cocina|cocinar|degustación|parrillada|asado|barbacoa|merienda|mariscos?|jantar|jantares|almoços?|almoçar|vinhos?|cervejas?|chope|churrascos?|culinária|cozinhar|degustação|petiscos?|lanche|dîner|dîners|déjeuner|repas|manger|restos?|vins?|bières?|cuisine|cuisiner|dégustation|goûter|apéros?|apéritif|th\\u00E9|ch\\u00E1",
  "Nightlife": "discotecas?|copas|noche|noches|bailar|baile|cócteles|cóctel|bares|bars?|festa|festas|balada|boteco|noite|dançar|danças?|danza|danse|coquetéis|drinques|fêtes?|soirées?|boîte|danser|cocktails?|boire un verre|nuit",
  "Music": "música|conciertos?|cantar|guitarra|en vivo|jazz|coro|concertos?|violão|ao vivo|samba|musique|chanter|chorale|guitare",
  "Culture": "museos?|galerías?|cultura|cultural|historia|patrimonio|templos?|iglesias?|catedral|exposición|artesanía|cerámica|casco antiguo|ciudad vieja|museus?|galerias?|história|patrimônio|igrejas?|exposição|artesanato|cerâmica|centro histórico|pagodes?|pagodas?|musées?|galeries?|histoire|patrimoine|églises?|cathédrale|exposition|expos?|artisanat|céramique|poterie|vieille ville",
  "Sports": "deportes?|fútbol|baloncesto|voleibol|correr|carrera|maratón|bicicletas?|ciclismo|gimnasio|tenis|bádminton|pádel|entrenamiento|esportes?|futebol|basquete|vôlei|corrida|maratona|pedalada|tênis|treino|foot|basket|volley|courir|course|footing|vélos?|cyclisme|entraînement",
  "Photography": "fotos?|fotografía|fotografia|atardecer|amanecer|puesta de sol|pôr do sol|nascer do sol|amanhecer|photographie|coucher de soleil|lever d[ue] soleil",
  "Adventure": "aventuras?|parapente|paracaidismo|puenting|tirolesa|tirolina|cuevas?|rafting|paraquedismo|cavernas?|grutas?|rapel|aventures?|parachute|tyrolienne|grottes?|spéléo",
  "Wellness": "meditación|meditar|bienestar|masajes?|relajación|relax|meditação|bem-estar|massage[mn]s?|relaxamento|relaxar|méditation|méditer|bien-être|massages?|détente|relaxation",
  "Social": "quedadas?|encuentros?|conocernos|conocer gente|hacer amigos|intercambio de idiomas|charlas?|reunión|juegos de mesa|encontros?|conhecer gente|fazer amigos|intercâmbio de idiomas|bate-papo|roda de conversa|jogos de tabuleiro|rencontres?|se rencontrer|se faire des amis|échange linguistique|jeux de société|retrouvailles",
  "Shopping": "compras|mercados?|mercadillo|rastro|feiras?|feirinha|brechó|march\\u00E9s?|shopping|boutiques?|friperies?|brocante|vide-grenier",
  "Nature": "naturaleza|bosque|jardín|jardines|parques?|pícnic|pájaros|natureza|floresta|jardim|jardins?|piquenique|pássaros|forêt|parcs?|pique-nique|oiseaux|balades?",
};
const patterns = new Map(Object.entries(WORDS).map(([category, words]) => [category, wholeWords(words, "giu")]));

/** The words of a category in a title that is not English. */
export const inRomance = (title: string, category: string): string[] => {
  const pattern = patterns.get(category), text = plainLatin(title);
  return !pattern || (looksEnglish(text) && !isRomance(text)) ? [] : [...text.matchAll(pattern)].map((found) => found[0]);
};
