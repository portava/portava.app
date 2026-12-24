/**
 * shareEventLink — open the system share sheet with an event's link.
 *
 * One rule for every "Share" / "Invite" button that sends an event to someone:
 * the event page's Share button and the Live Pulse card's "Invite" both call
 * this, so the link and the message cannot drift apart.
 *
 * POST /api/events/:id/share-link mints an event_share_links row and returns
 * the token raw (it does not return a URL). Only a host or co-host can mint
 * one: anyone else gets a 403, which is not a failure to share, so the link
 * then falls back to the event's own landing path. The event's own visibility
 * rules still decide what the person who opens the link can see.
 */
import { Alert, Share } from 'react-native';
import { shareEvent } from '../services/events.ts';
import { canonicalUrl } from '../constants/canonicalUrl.ts';
import { withLink } from './shareLink.ts';

export async function shareEventLink(eventId: string, title: string, current: () => boolean): Promise<void> {
  const res = await shareEvent(eventId).catch(() => null);
  if (!current()) return;
  const token = res?.ok ? res.data?.token : null;
  if (!token && !res?.guestLink) {
    Alert.alert('Could not share', 'Refresh this event and try again.');
    return;
  }
  const path = `/event/${encodeURIComponent(eventId)}`;
  const url = canonicalUrl(token ? `${path}?share=${encodeURIComponent(token)}` : path);
  try {
    await Share.share({ title, ...withLink(`Check out this event on Portava: ${title}`, url) });
  } catch { }
}
