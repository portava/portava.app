import { countryCodeFromName } from "./countryLookup.js";
import type { CatalogEntryForPrompt } from "./artDirection.js";

// Subjects for premium, text-free versions of the illustrated destinations.
// Match the country as well as the city so Paris in the US never borrows
// the Eiffel Tower.
const subjects: Record<string, string> = {
  "PH:cebu": "the twin pylons of the Cebu–Cordova bridge above a small outrigger banca",
  "PH:manila": "Manila Cathedral's green dome and bell tower framed by Intramuros palms",
  "PH:davao": "a Philippine eagle gliding in front of Mount Apo's forested slopes",
  "JP:tokyo": "Tokyo Tower behind a temple roof with cherry blossoms in the foreground",
  "TH:bangkok": "Wat Arun across the Chao Phraya with a long-tail boat",
  "ID:bali": "a split candi bentar gate framing a volcanic ridge and palms",
  "SG:singapore": "Marina Bay Sands and the curved ArtScience Museum reflected in the bay",
  "KR:seoul": "Gwanghwamun's sweeping tiled roofs and N Seoul Tower on Namsan",
  "VN:ho chi minh city": "Bitexco Financial Tower's projecting helipad and boats on the Saigon River",
  "TW:taipei": "Taipei 101's stacked tiers above the green Elephant Mountain ridgeline",
  "MY:kuala lumpur": "the Petronas Twin Towers connected by their skybridge above KLCC Park",
  "JP:kyoto": "a vermilion torii gateway with a receding path at Fushimi Inari",
  "VN:da nang": "the Dragon Bridge's yellow curves and illuminated head reflected in the Han River",
  "HK:hong kong": "a red-sailed junk in Victoria Harbour beneath the angular Bank of China Tower",
  "JP:osaka": "Osaka Castle's layered green roofs above pink spring blossoms",
  "CN:shanghai": "the Oriental Pearl Tower's spheres beside the twisting Shanghai Tower across the Huangpu",
  "FR:paris": "the Eiffel Tower seen from a stone bridge over the Seine",
  "GB:london": "Elizabeth Tower's clock face with a red double-decker bus on Westminster Bridge",
  "ES:barcelona": "the pierced spires of the Sagrada Família above a curved mosaic terrace",
  "PT:lisbon": "a yellow Remodelado tram climbing a tiled street beneath overhead cables",
  "TR:istanbul": "the Blue Mosque's stepped domes and slender minarets above a Bosphorus ferry",
  "IT:rome": "the Colosseum's broken oval and stacked arches beneath umbrella pines",
  "NL:amsterdam": "narrow stepped canal houses reflected below a brick arch bridge",
  "IS:reykjavik": "Hallgrímskirkja's stepped facade under sweeping northern lights",
  "IT:venice": "the Campanile of San Marco across the lagoon with a gondola in silhouette",
  "AE:dubai": "Burj Khalifa's tapering setbacks rising above the Dubai Fountain",
  "US:new york": "the Empire State Building's stepped crown above Manhattan water towers",
  "US:boston": "the Custom House clock tower behind sailboats on Boston Harbor",
  "CA:toronto": "the CN Tower and the curved Rogers Centre dome on Lake Ontario",
  "US:san francisco": "a vermilion Golden Gate Bridge tower with fog curling over the Marin Headlands",
  "US:los angeles": "a palm-lined avenue leading to the domes of Griffith Observatory",
  "MX:mexico city": "the gilded Angel of Independence on its column above Paseo de la Reforma",
  "BR:rio de janeiro": "Corcovado and Christ the Redeemer overlooking Sugarloaf Mountain and the bay",
  "AU:sydney": "the white shells of Sydney Opera House with a small harbour ferry",
  "EG:cairo": "the pyramids of Giza seen from the edge of Greater Cairo at golden hour",
  "CA:vancouver": "the white sails of Canada Place against the North Shore Mountains",
  "US:chicago": "Willis Tower's dual antennas and the X-braced 875 North Michigan Avenue above Lake Michigan",
  "DE:berlin": "the Brandenburg Gate and its quadriga with the Fernsehturm in the distance",
  "IN:mumbai": "the Gateway of India's basalt arch and a small ferry at Apollo Bunder",
  "US:seattle": "the Space Needle in front of Mount Rainier and evergreen hills",
};

const aliases = new Map(Object.entries({
  "cebu city": "cebu", "metro manila": "manila", "davao city": "davao",
  "new york city": "new york", nyc: "new york", "ciudad de mexico": "mexico city",
  "taipei city": "taipei", saigon: "ho chi minh city", danang: "da nang",
  lisboa: "lisbon", roma: "rome", venezia: "venice", bombay: "mumbai",
}));

export function cityArtDirection(entry: CatalogEntryForPrompt): string | null {
  if (!["city", "check_in", "location", "trip"].includes(entry.stamp_type)) return null;
  const city = entry.city?.trim() || (entry.stamp_type === "city" && entry.display_name?.trim());
  if (!city) return null;
  const key = city.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d").replace(/\s+/g, " ");
  const code = countryCodeFromName(entry.country_code) ?? countryCodeFromName(entry.country);
  const subject = subjects[code + ":" + (aliases.get(key) ?? key)];
  const focus = subject ?? "one real local landmark with a characteristic street, transit or landscape detail from this place";
  return `City: ${city}${code ? " (" + code + ")" : ""}. Feature ${focus}. ` +
    "Keep the silhouette recognizable at thumbnail size. Avoid generic skylines and landmarks from other cities.";
}
