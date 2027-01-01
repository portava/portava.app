import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { CalendarClock } from 'lucide-react-native';
import { brand, corner } from '../../theme/brand.ts';
import { meetupWallUtc } from '../../lib/meetupTime.ts';

interface Props {
  startsAt?: string | null;
  /** The day alone, while no time is set. */
  approximateDate?: string | null;
  /** Past or called off. */
  quiet?: boolean;
}

/**
 * The day of a meetup as a sheet of a calendar, with the day the organizer chose (see lib/meetupTime.ts: it is never read in
 * the zone of the phone). Without a day it shows a calendar. Hidden from screen readers: the row says when in one sentence.
 */
export function MeetupDay({ startsAt, approximateDate, quiet }: Props) {
  const at = meetupWallUtc(startsAt) ?? meetupWallUtc(approximateDate);
  const part = (options: Intl.DateTimeFormatOptions) => at?.toLocaleDateString(undefined, { ...options, timeZone: 'UTC' });
  const words = quiet ? brand.ink : brand.paper;
  return (
    <View style={[s.sheet, quiet && s.quiet]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      {at ? (
        <>
          <Text maxFontSizeMultiplier={1.2} style={[s.small, { color: words }]}>{part({ weekday: 'short' })}</Text>
          <Text maxFontSizeMultiplier={1.2} style={[s.day, { color: words }]}>{part({ day: 'numeric' })}</Text>
          <Text maxFontSizeMultiplier={1.2} style={[s.small, { color: words }]}>{part({ month: 'short' })}</Text>
        </>
      ) : <CalendarClock size={30} color={words} strokeWidth={2} />}
    </View>
  );
}

const s = StyleSheet.create({
  sheet: { width: 74, minHeight: 88, alignSelf: 'flex-start', alignItems: 'center', justifyContent: 'center', borderRadius: corner.tile, paddingVertical: 10, backgroundColor: brand.ink },
  quiet: { backgroundColor: brand.soft },
  day: { fontSize: 34, lineHeight: 35, fontWeight: '900', letterSpacing: -1.6, fontVariant: ['tabular-nums'] },
  small: { fontSize: 14, lineHeight: 17, fontWeight: '700', letterSpacing: -0.2 },
});
