/** What people type when they look for something we only know by an English code or name (lib/searchWords.ts). Several words are separated by commas. Never shown to anybody. */
export const searchWords = {
  // Another word for a category. The name it has in placeType is always looked for as well.
  food: "food",
  restaurant: "restaurant",
  cafe: "cafe",
  drink: "drink",
  nightlife: "nightlife",
  nightclub: "nightclub",
  bar: "bar",
  beach: "beach",
  nature: "nature",
  culture: "culture",
  shopping: "shopping",
  festival: "festival",
  event: "event",
  market: "market",
  adventure: "adventure",
  wellness: "wellness",
  viewpoint: "viewpoint",
  local_secret: "local secret",
  // The names of a city. The first one is a part of the other common ways to write it. Marks and capitals do not matter.
  city_hanoi: "hanoi",
  city_da_nang: "da nang, danang",
  city_hoi_an: "hoi an, hoian",
  city_ho_chi_minh: "ho chi minh, ho chi minh city, saigon, hcmc",
} as const;
