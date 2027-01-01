/**
 * The words of a question to Compass: how they are compared, and what this map knows about them.
 * Everything here is pure and about English words; a name in any other language or script is looked for as it is written.
 */
import { strokeFold } from "../lib/canonicalLocations.js";
import type { CanonicalCategory } from "../lib/placeCategories.js";

export type MapKind = "event" | "place" | "hidden_gem";
export type NeverOnMap = "buddy" | "people" | "trip";

// ── Comparing ────────────────────────────────────────────────────────────────

/** Without accents, capitals and apostrophes; "Joe's" and "Joes" are both "joe" in the end (see `singles`). */
export const fold = (text: string) => strokeFold(text).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/['’‘`]s\b/g, "").replace(/['’‘`]/g, "");
export const wordsOf = (text: string): string[] => fold(text).match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}]*/gu) ?? [];
export const list = (words: string) => words.split(/\s+/).filter(Boolean);
/** A word as it stands and for one thing: "beaches" is "beach", "houses" is "house". Forms that are no words do no harm. */
export function singles(word: string): string[] {
  if (word.length < 4 || !word.endsWith("s") || word.endsWith("ss")) return [word];
  return [word, word.slice(0, -1), ...(word.endsWith("es") ? [word.slice(0, -2)] : []), ...(word.endsWith("ies") ? [`${word.slice(0, -3)}y`] : [])];
}
/** What a table says about a word, for one thing or for several. */
export const lookUp = <T>(table: ReadonlyMap<string, T>, word: string): T | undefined => singles(word).map((one) => table.get(one)).find((one) => one !== undefined);
/** What somebody does, and the same without "ing". "Parking" is not for a park, "bowling" not for a bowl. */
const DOING = new Set(list(`surfing hiking diving climbing swimming sailing kayaking skiing camping cycling biking running dancing trekking rafting
  snorkeling snorkelling cooking painting clubbing walking skating singing`));
/** "surfing" also finds "surf", "hiking" finds "hike". */
export function formsOf(word: string): string[] {
  const stem = DOING.has(word) ? word.slice(0, -3) : null;
  return stem ? [word, stem, `${stem}e`, stem.replace(/(.)\1$/, "$1")] : [word];
}

const LATIN = /^[a-z0-9]+$/;
/** What is looked for in a text, made once for a question. */
export interface Sought {
  whole: readonly string[];
  /** Long enough that a longer word may go on: "beach", "beachfront". */
  begins: readonly string[];
  /** A script without spaces is looked through. */
  inside: readonly string[];
}
export function seek(words: readonly string[]): Sought {
  const whole = [...new Set(words.filter((word) => LATIN.test(word)).flatMap(singles))];
  return { whole, begins: whole.filter((one) => one.length >= 5), inside: words.filter((word) => !LATIN.test(word)) };
}
/** A text that is looked through, made once for a row: with 2,000 rows and a long question this must not be done again for every pair. */
export interface Held { words: readonly string[]; forms: ReadonlySet<string> }
export const hold = (words: readonly string[]): Held => ({ words, forms: new Set(words.flatMap(singles)) });
export const says = (held: Held, sought: Sought): boolean =>
  sought.whole.some((one) => held.forms.has(one))
  || sought.begins.some((one) => held.words.some((word) => word.startsWith(one)))
  || sought.inside.some((one) => held.words.some((word) => word.includes(one)));

// ── What the words mean ──────────────────────────────────────────────────────

interface Meaning {
  also: readonly string[];
  /** A row of this category has the word. */
  category?: CanonicalCategory;
  /** A row of this category is only the closest: not every restaurant has sushi. */
  near?: CanonicalCategory;
  /** What else says the same counts only as what a row is, not in its name or text: a restaurant "with a garden" is no sight. */
  byLabel?: true;
}
const NIGHT = "bar pub cocktail lounge tavern brewery taproom speakeasy";
/** What else says the same, the category that stands for it, or the one that only comes near. Without any, a word has to be found in the text of a row. */
const MEANINGS: readonly [words: string, also: string, category?: CanonicalCategory, near?: CanonicalCategory, byLabel?: true][] = [
  ["food eat eating hungry", "food restaurant eatery dining kitchen", "food"],
  ["restaurant eatery dinner lunch dining meal", "restaurant eatery dining kitchen", "food"], // an event with food is none
  ["breakfast brunch", "breakfast brunch cafe", undefined, "food"],
  [`pizza pasta sushi ramen noodle pho curry burger steak seafood taco tapas paella kebab dumpling dim sum hotpot barbecue bbq buffet snack street
    vegan vegetarian halal kosher bakery pastry cake dessert cream gelato sandwich tea sweet`, "", undefined, "food"],
  ["karaoke beer wine whisky whiskey sake gin rum casino", "", undefined, "nightlife"],
  ["surf surfing snorkel snorkeling snorkelling dive diving", "surf snorkeling diving", undefined, "beaches"],
  ["bar pub drink drinking cocktail", NIGHT, "nightlife"],
  ["nightlife club clubbing nightclub party", "nightlife club nightclub dance dj disco party", "nightlife"],
  ["dance dancing", "nightlife club nightclub dance dj disco", "nightlife"],
  ["coffee cafe", "coffee cafe espresso roastery", undefined, "food"],
  ["beach seaside", "beach bay cove", "beaches", undefined, true], // "Gardens by the Bay" is no beach
  ["swim swimming", "swimming beach pool", "beaches"], // a park with a pool is no beach
  ["sight sightseeing attraction landmark monument", `attraction landmark monument temple palace castle cathedral museum gallery viewpoint lookout garden
    park church shrine square ruins heritage historic`, "places", undefined, true],
  ["history historic historical heritage", "history historic historical heritage museum ruins landmark monument", undefined, undefined, true],
  ["culture cultural", "cultural museum gallery theatre theater historic heritage temple shrine", undefined, undefined, true],
  ["activity adventure", "activity adventure", "activities"],
  ["museum gallery exhibition art", "museum gallery exhibition art"],
  ["temple shrine pagoda", "temple shrine pagoda wat"],
  ["church cathedral chapel", "church cathedral basilica chapel"],
  ["park garden", "park garden"],
  ["nature", "nature park garden forest waterfall reserve trail mountain island"],
  ["hike hiking trek trekking trail", "hike hiking trail trek mountain volcano"],
  ["market bazaar", "market bazaar"],
  ["souvenir gift", "souvenir gift shop shopping market"],
  ["shop shopping mall store", "shopping shop mall market boutique store"],
  ["view viewpoint lookout panorama skyline", "view viewpoint lookout observatory observation skyline panorama"],
  ["sunset", "sunset viewpoint"],
  ["rooftop", "rooftop sky"],
  ["music concert gig band", "music concert gig band jazz dj"],
  ["shows performance", "show theatre theater performance comedy cabaret opera concert"], // "show me" is no show
  ["theatre theater", "theatre theater opera cabaret"],
  ["comedy", "comedy standup cabaret"],
  ["kid child children family", "kids children family zoo aquarium playground"],
  ["spa massage sauna", "spa massage sauna onsen"],
  ["wellness", "spa massage wellness sauna onsen"],
  ["gym fitness workout", "gym fitness"],
  ["hotel hostel accommodation stay sleep", "hotel hostel resort guesthouse"],
];
export const MEANING: ReadonlyMap<string, Meaning> = new Map(MEANINGS.flatMap(([words, also, category, near, byLabel]) =>
  list(words).map((word) => [word, { also: list(also), category, near, byLabel }] as const)));
/** After something to eat or drink they say nothing more: a coffee shop is a cafe, a ramen shop has ramen. */
export const HOUSES = new Map(list("shop store house joint stall").map((word) => [word, true] as const));

const PLACES: readonly MapKind[] = ["place", "hidden_gem"]; // a hidden gem is a place as well
export const KINDS = new Map<string, readonly MapKind[]>([
  ...list("event happening").map((word) => [word, ["event"]] as const),
  ["gem", ["hidden_gem"]],
  ...list("place spot somewhere location venue").map((word) => [word, PLACES] as const),
]);
export const NEVER = new Map<string, NeverOnMap>([
  ...list("buddy").map((word) => [word, "buddy"] as const),
  ...list("friend people person traveler traveller crew someone anyone").map((word) => [word, "people"] as const),
  ...list("trip itinerary").map((word) => [word, "trip"] as const),
]);
/** They say nothing about what is looked for, or are an opinion that no row can be held to. */
const FILLERS = new Set(list(`
  a an the this that these those some any all every each more most other another it its is are was be been am do does did done can could
  would should will shall may might must have has had having i im ive id me my mine we us our you your he she they them their
  what whats which who whos where wheres when why how there theres here please hi hey hello ok thanks thank tell show find get give got
  go going gone see look looking search want wanna need like love try visit visiting explore discover recommend recommended recommendation
  suggest suggestion idea option thing something anything stuff best top good great nice cool fun awesome amazing lovely interesting favorite
  favourite right now live soon later today tonight tomorrow day week weekend month next upcoming currently in on at to from of or and but so
  if as up out about just also really very much many few lot only yes city town area neighborhood neighbourhood map compass rumazi
  travel traveling travelling nearby around close let know sure far too instead else moment cant cannot wont never
  over coming until till before after during between through one two three four five six weekday plan meet overly
  into yet still again take taking bring spend spending enjoy bored kind sort type way must tasty delicious yummy
  fly flying landed arrive arriving arrived stayed staying driving moving planning passing leaving were thats ill weve youre youve theyre
  couldnt didnt havent hasnt wasnt werent wouldnt shouldnt`));
/** They put a row first. Most rows say nothing about them, so none is left out. */
export const EXTRAS = new Set(list(`
  quiet calm chill cozy cosy relaxed romantic cheap budget affordable inexpensive free expensive luxury fancy upscale local authentic
  traditional modern busy lively crowded small big large old new beautiful pretty famous popular trending open late early night evening
  morning afternoon outdoor outdoors indoor indoors safe accessible touristy loud noisy smoking overpriced english couple
  hang relax sit work read walk summer winter autumn rain rainy downtown center centre
  kid kids child children family families friendly wheelchair stroller pet pets dog dogs
  relaxing unique unusual underrated rated iconic scenic trendy hip cute instagrammable photogenic photo photos picture pictures date solo locals hour hours`));
/** What follows them describes the thing before it: "bars near the beach", "cafe with wifi". */
export const DESCRIBES = new Set(list("near by beside with for overlooking"));
/** What follows them is not wanted, until one of ENDS_NOT: "bars but not clubs in Tokyo". */
export const NOT = new Set(list("no not without except excluding avoid avoiding dont doesnt isnt arent minus"));
export const ENDS_NOT = new Set(list("in near by beside at around from with for where what which who when why how if but just only instead please"));
export const BEFORE_A_CITY = new Set(list("in near around at to from of visiting"));
/** What follows them says where, or what it should have: for "restaurants and bars in Shinjuku" it holds for both. */
export const OF_ALL = new Set([...DESCRIBES, ...list("in around at")]);
/** They make the quality after them stronger: "not too expensive restaurants". */
export const STRONGER = new Set(list("too so very that overly"));

/** "things" is a filler as "thing" is, but "shows" is not "show" (me). */
export const isFiller = (word: string) => FILLERS.has(word) || (!MEANING.has(word) && singles(word).some((one) => FILLERS.has(one)));
/** Does this map know anything about the word? Otherwise it can be a name. */
export const isKnown = (word: string) => isFiller(word) || EXTRAS.has(word) || DESCRIBES.has(word) || NOT.has(word)
  || [MEANING, KINDS, NEVER].some((table) => lookUp<unknown>(table, word) !== undefined);

/** Said in several words. */
export const SAYINGS: readonly [RegExp, string][] = [
  [/\b(?:hidden|secret) (?:gems?|spots?|places?)\b|\boff the beaten (?:path|track)\b/g, " gem "],
  [/\b(?:what|whats|anything|something) (?:is )?(?:happening|going on|on)\b(?! (?:the|a|my)\b(?! (?:\d|weekend)))/g, " event "],
  [/\b(?:local|tour) guides?\b/g, " buddy "],
  [/\blive (music|concerts?|bands?|jazz)\b/g, " $1 "],
  [/\b(a|any|live|comedy|magic|drag|light|cabaret) show\b/g, " $1 shows "],
  [/\bnight clubs?\b/g, " nightclub "],
  // "Why don't we go to a bar?" and "I don't know any bars here" ask for one, and "no plans tonight" refuses nothing.
  [/\bwhy (?:dont|do not) (?:we|you|i)\b|\b(?:dont|do not) (?:you|we) have\b|\bdo (?:you|we) not have\b|\b(?:dont|do not) (?:know|see)\b/g, " "],
  [/\b(?:no|(?:dont|do not) have(?: any| a)?) (?=(?:\w+ )?(?:plans?|ideas?|clue|preferences?)\b)|\b(?:clue|preferences?)\b/g, " "],
  [/\bnot (?:really )?(?:interested in|in the mood for|looking for|(?:a )?(?:big )?fans? of|keen on|into)\b/g, " not "],
  // The journey says where and when, and is not what is looked for.
  [/\b(?:on|during|planning|for) (?:(?:a|an|my|our|the|this|another) )?(?:\w+ )?(?:trip|vacation|holidays?|honeymoon|layover|stopover)\b|\b(?:(?:my|our|the) )?(?:first|good|great|nice|free|spare) time\b/g, " "],
  [/\bwed (?=like|love|want|prefer|rather)/g, " we "],
  [/\bwhy not\b|\bdont miss\b|\bnothing but\b|\b(?:isnt|arent) there\b|\b(?:is|are) there no\b|\b(?:with)?in walking distance\b/g, " "],
  // "I can't eat seafood" refuses the seafood, and "I don't drink" the drinks.
  [/\b(?:cant|cannot|can not|dont|do not|wont|never) (?:eat|have|drink) (?=[a-z])(?!and\b|or\b|so\b|but\b)/g, " not "],
  [/\b(?:cant|cannot|can not|wont|never) (eat|drink)\b/g, " not $1 "],
  [/\bin the (?:sun|shade|open air)\b/g, " outdoors "],
  [/\b(?:anything|everything|all) but\b|\b(?:other than|apart from|rather than|instead of)\b/g, " not "],
  [/\bnot (?:too |so |very )?far (?:away )?from\b/g, " near "], [/\bnot only\b/g, " "],
  [/\b(?:with|for) (?:my |our |the |some )*(?:friends?|crew|group|people|travel buddies|buddies|buddy)\b/g, " "],
  [/\b(?:near|around|close to|by) (?:me|us|here|my location|where (?:i am|we are))\b|\bnear ?by\b|\bclose by\b/g, " "],
];
/** Where nobody told Compass anything about: the hotel, the airport, the meeting point. */
export const UNKNOWN_PLACE = /\b(?:near|around|close to|next to|by|at) (?:(?:my|our|the) )?(?:hotel|hostel|airbnb|accommodation|apartment|airport|meeting (?:point|spot|place))\b/g;
