import { appLocale, codeText, tr } from '../../i18n/index.ts';

/**
 * What people pick in the travel profile: styles, pace, budget, planning, what they look for, when they are free, food.
 * It is stored as the English word it was picked by ("Slow travel", "hidden_gems") and stays so; here is only how such a
 * word is shown. English shows the stored word itself. A word that is not in the list is shown as it is.
 */
const WORDS: Record<string, string> = {
  adventure: tr('profile.adventure'), culture: tr('profile.culture'), luxury: tr('profile.luxury'), backpacking: tr('profile.backpacking'),
  slow_travel: tr('profile.slowTravel'), road_trips: tr('profile.roadTrips'), city_breaks: tr('profile.cityBreaks'),
  beach_sun: tr('profile.beachSun'), photography: tr('profile.photography'), wildlife: tr('profile.wildlife'), hiking: tr('profile.hiking'),
  solo: tr('profile.solo'), couple: tr('profile.couple'), group: tr('profile.groupTravel'), groups: tr('profile.groupTravel'),
  small_group: tr('profile.smallGroup'), big_group: tr('profile.bigGroup'), open_to_any: tr('profile.openToAny'),
  mixed: tr('profile.mixedFlexible'), business: tr('profile.businessTravel'),
  slow: tr('profile.slowRelaxed'), relaxed: tr('profile.relaxed'), balanced: tr('profile.balanced'), packed: tr('profile.packed'),
  budget: tr('profile.budget'), mid_range: tr('profile.midRange'), flexible: tr('profile.flexible'),
  planner: tr('profile.planner'), spontaneous: tr('profile.spontaneous'),
  chill: tr('profile.chill'), social: tr('profile.social'), adventurous: tr('profile.adventurous'), anything_goes: tr('profile.anythingGoes'),
  friends: tr('common.friends'), activities: tr('profile.activities'), nightlife: tr('profile.nightlife'), food: tr('profile.foodDrink'),
  food_drink: tr('profile.foodDrink'), sightseeing: tr('profile.sightseeing'), hidden_gems: tr('profile.hiddenGems'), local_help: tr('profile.localHelp'),
  morning: tr('profile.morning'), afternoon: tr('profile.afternoon'), evening: tr('profile.evening'), late: tr('profile.late'), late_night: tr('profile.lateNight'),
  street_food: tr('profile.streetFood'), seafood: tr('profile.seafood'), vegetarian: tr('profile.vegetarian'), vegan: tr('profile.vegan'),
  local_cuisine: tr('profile.localCuisine'), fine_dining: tr('profile.fineDining'), coffee: tr('profile.coffee'),
  bars: tr('profile.bars'), clubs: tr('profile.clubs'), live_music: tr('profile.liveMusic'), rooftop: tr('profile.rooftop'),
  night_markets: tr('profile.nightMarkets'),
};

export function travelWord(stored: string): string {
  const word = appLocale() === 'en' ? undefined : WORDS[stored.trim().toLowerCase().replace(/\W+/g, '_')];
  return word ?? codeText(stored);
}
