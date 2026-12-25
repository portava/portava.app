import { auth } from './auth.ts';
import { buddy } from './buddy.ts';
import { buddyBooking } from './buddyBooking.ts';
import { buddyHost } from './buddyHost.ts';
import { calls } from './calls.ts';
import { circle } from './circle.ts';
import { codes } from './codes.ts';
import { common } from './common.ts';
import { compass } from './compass.ts';
import { compassSettings } from './compassSettings.ts';
import { countries } from './countries.ts';
import { discovery } from './discovery.ts';
import { events } from './events.ts';
import { gems } from './gems.ts';
import { input } from './input.ts';
import { intel } from './intel.ts';
import { itinerary } from './itinerary.ts';
import { layover } from './layover.ts';
import { legal } from './legal.ts';
import { map } from './map.ts';
import { media } from './media.ts';
import { meetups } from './meetups.ts';
import { memories } from './memories.ts';
import { passport } from './passport.ts';
import { posts } from './posts.ts';
import { profile } from './profile.ts';
import { safety } from './safety.ts';
import { settings } from './settings.ts';
import { stamps } from './stamps.ts';
import { stories } from './stories.ts';
import { system } from './system.ts';
import { telegraph } from './telegraph.ts';
import { time } from './time.ts';
import { tripLive } from './tripLive.ts';
import { tripPayments } from './tripPayments.ts';
import { trips } from './trips.ts';
import { ui } from './ui.ts';
import { units } from './units.ts';

export const en = {
  auth, buddy, buddyBooking, buddyHost, calls, circle, codes, common,
  compass, compassSettings, countries, discovery, events, gems, input, intel, itinerary,
  layover, legal, map, media, meetups, memories, passport, posts,
  profile, safety, settings, stamps, stories, system, telegraph, time,
  tripLive, tripPayments, trips, ui, units,
} as const;
