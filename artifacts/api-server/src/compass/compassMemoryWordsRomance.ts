/** The words of compassMemoryLanguages.ts in Spanish, Portuguese and French, beside the names in our own list of places. */
import { plainLatin } from "./writtenForms.js";

/** One spelling for a word in the singular and the plural, with and without its accents: "Cafés" and "cafe". Both sides are spelled this way, so what it does to other words does no harm. Without its accent "thé" would be the English "the". */
export const romanceWord = (text: string): string => plainLatin(text).replace(/(?<!\p{L})th\u00E9s?(?!\p{L})/giu, "tisane").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/(?<=\p{L}{3})[sx](?!\p{L})/gu, "");

/** "Sin mariscos", "ni museos": what follows is not wanted, what stands in front of it may be. Who "cannot live without the beach" likes it. */
const WITHOUT = String.raw`(?<!viv(?:e|er|ir|re) )(?:sin|sem|sans|nada de|ni|nem|salvo|excepto|exceto|sauf)(?!\p{L})`;
/** What somebody does not like, does not eat or avoids. It must not weigh for a place. */
const REFUSED = new RegExp(String.raw`(?<!\p{L})(?:(?:no|nunca|jamás|tampoco|não) (?:(?:me|le|les|te|nos|lhe|se|la|lo|es|é|son|são|está|tiene|tem|(?:pued|pod|deb|dev)\p{L}*) ){0,3}(?:gust|gost|interes|quier|quer|com|beb|soport|suport|aguant|visit|v[ao](?:n|i|y)?(?!\p{L})|ir(?!\p{L})|tom|curt|busc|atra|apetec|fan(?!\p{L})|fã)\p{L}*|(?:no|não) (?:l[oa]s|[oa]s)(?! (?:hay|há|tem)(?!\p{L}))|n(?:e |')\p{L}+ (?:pas|jamais|plus)|pas (?:de|du|des|fan|les?|la)|pas d'\p{L}+|aucune? (?:intérêt|envie)|${WITHOUT}|[ée]vit\p{L}+|odi[ao]\p{L}*|odei\p{L}*|d[ée]test\p{L}+|horreur|aburr\p{L}+|disgust\p{L}+|miedo|medo|asco|nojo|entedi\p{L}+|ennui\p{L}+|al[eé]rgi\p{L}+|allergi\p{L}+|intol[eé]ran\p{L}+)(?!\p{L})`, "iu");
/** The clauses that say what somebody likes. "No le gustan los museos, las playas ni …" goes on over a comma, "pero" turns it round. */
export const likedIn = (text: string): string =>
  plainLatin(text).split(CLAUSES).filter((clause) => !REFUSED.test(clause)).join(" . ");
const CLAUSES = new RegExp(String.raw`[.;!?\n]|(?<!\p{L})(?:pero|sino|aunque|mas|porém|mais|cependant|par contre)(?!\p{L})|,(?=\s*(?:no|não|pas|ne|n'\p{L}+|[ée]vit\p{L}+|odi[ao]\p{L}*|odeia|d[ée]test\p{L}+)(?!\p{L}))|(?<!\p{L})(?=${WITHOUT})`, "iu");

export const ROMANCE_ALSO: Record<"es" | "pt" | "fr", Record<string, string>> = {
  es: {
    "cafetería": "coffee cafe", "cafe": "coffee cafe", "cafés": "coffee cafe", "restaurante": "restaurant food", "comida": "food", "comida callejera": "street food", "puestos callejeros": "street food", "marisco": "seafood", "pescado": "seafood", "vegetariano": "vegetarian", "vegetariana": "vegetarian", "vegano": "vegan", "vegana": "vegan",
    "playa": "beach", "senderismo": "hiking", "caminatas": "hiking", "excursionismo": "hiking", "montaña": "mountain", "naturaleza": "nature", "bosque": "nature", "mercado": "market", "mercado nocturno": "night market", "mercadillo": "market", "vida nocturna": "nightlife", "salir de noche": "nightlife", "discoteca": "nightlife club", "bar": "bar", "bares": "bar", "azotea": "rooftop bar",
    "tranquilo": "quiet", "tranquila": "quiet", "silencioso": "quiet", "miradores": "viewpoint sightseeing", "mirador": "viewpoint sightseeing", "vistas": "viewpoint sightseeing", "música en vivo": "live music", "música en directo": "live music", "fotografía": "photography", "museo": "museum", "galería": "gallery", "arte": "art", "templo": "temple", "parque": "park", "jardines": "garden", "jardín": "garden", "isla": "island", "aguas termales": "spa", "compras": "shopping", "historia": "history",
  },
  pt: {
    "cafeteria": "coffee cafe", "café": "coffee cafe", "restaurante": "restaurant food", "comida": "food", "comida de rua": "street food", "frutos do mar": "seafood", "peixe": "seafood", "vegetariano": "vegetarian", "vegetariana": "vegetarian", "vegano": "vegan", "vegana": "vegan",
    "praia": "beach", "trilha": "hiking", "caminhadas": "hiking", "montanha": "mountain", "natureza": "nature", "floresta": "nature", "mercado": "market", "feira": "market", "mercado noturno": "night market", "feira noturna": "night market", "vida noturna": "nightlife", "balada": "nightlife club", "bar": "bar", "bares": "bar", "terraço": "rooftop bar",
    "tranquilo": "quiet", "tranquila": "quiet", "sossegado": "quiet", "silencioso": "quiet", "mirante": "viewpoint sightseeing", "vistas": "viewpoint sightseeing", "música ao vivo": "live music", "fotografia": "photography", "museu": "museum", "galeria": "gallery", "arte": "art", "templo": "temple", "parque": "park", "jardins": "garden", "jardim": "garden", "ilha": "island", "fontes termais": "spa", "compras": "shopping", "história": "history",
  },
  fr: {
    "café": "coffee cafe", "restaurant": "restaurant food", "resto": "restaurant food", "cuisine": "food", "cuisine de rue": "street food", "street food": "street food", "fruits de mer": "seafood", "poisson": "seafood", "végétarien": "vegetarian", "végétarienne": "vegetarian", "végane": "vegan", "vegan": "vegan",
    "plage": "beach", "randonnée": "hiking", "rando": "hiking", "montagne": "mountain", "nature": "nature", "forêt": "nature", "marché": "market", "marché de nuit": "night market", "marché nocturne": "night market", "vie nocturne": "nightlife", "boîte de nuit": "nightlife club", "bar": "bar", "rooftop": "rooftop bar",
    "calme": "quiet", "tranquille": "quiet", "point de vue": "viewpoint sightseeing", "belles vues": "viewpoint sightseeing", "panorama": "viewpoint sightseeing", "musique live": "live music", "concert": "live music", "photographie": "photography", "musée": "museum", "galerie": "gallery", "art": "art", "temple": "temple", "parc": "park", "jardin": "garden", "île": "island", "sources chaudes": "spa", "shopping": "shopping", "histoire": "history",
  },
};
