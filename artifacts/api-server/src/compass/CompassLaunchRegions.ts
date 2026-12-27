/**
 * The operator's switches that decide what Compass may offer: the kind of an
 * item, and the country and the city it names.
 *
 * The gates of the feed (CompassSafetyFilter, CompassEligibilityEngine), a feed
 * that was kept (CompassItemHydrator) and the question for the cards on a screen
 * (CompassCardRecheck) ask here, so that a card leaves everywhere at once and
 * does not come back with the next read of the list.
 */
type Flags = Readonly<Record<string, boolean>>;
/** What the feed knows of an item's place. An item that names none is held back by no region. */
export interface NamedPlace { country?: string | null; city?: string | null }

const switchOf = (level: "COUNTRY" | "CITY", name: string) => `COMPASS_${level}_${name.toUpperCase().replace(/\s+/g, "_")}_ENABLED`;

/** Under the launch control a country has to be switched on: one without a switch is held back. */
export const outsideLaunchControl = (flags: Flags, { country }: NamedPlace): boolean =>
  !!flags["COMPASS_LAUNCH_CONTROL_ENABLED"] && !!country && !flags[switchOf("COUNTRY", country)];

/** Without it only a country that was switched off is held back. */
export const countryNotLaunched = (flags: Flags, { country }: NamedPlace): boolean =>
  !!flags["COMPASS_COUNTRY_LAUNCH_REQUIRED"] && !!country && flags[switchOf("COUNTRY", country)] === false;

/** The same for a city. */
export const cityNotLaunched = (flags: Flags, { city }: NamedPlace): boolean =>
  !!flags["COMPASS_CITY_LAUNCH_REQUIRED"] && !!city && flags[switchOf("CITY", city)] === false;

/** All the switches together, for an item that was let through before. */
export function heldBackByOperator(flags: Flags, item: NamedPlace & { type: string }): boolean {
  const kind = `COMPASS_${item.type.toUpperCase()}`;
  return !!flags[`${kind}_SAFETY_BLOCK`] || flags[`${kind}_ENABLED`] === false ||
    outsideLaunchControl(flags, item) || countryNotLaunched(flags, item) || cityNotLaunched(flags, item);
}
