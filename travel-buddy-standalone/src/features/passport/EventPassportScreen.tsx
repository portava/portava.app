/**
 * EventPassportScreen — what a scanned temporary event Passport looks like
 * (spec §25, §31, Phase 8).
 *
 * Everything on this screen came from ONE server call
 * (`resolveEventPassport`), which returns the narrow `event` projection: photo,
 * FIRST name, @handle, verification, permitted home country, the broad
 * at-event city, what they are currently up for, and the server-projected
 * Follow/Connect flags. There is nothing else to render, because the server
 * never sends anything else.
 *
 * Two rules this screen deliberately does NOT implement, because they are the
 * server's (§30 "Actions must be server-projected"):
 *
 *   • Whether the share is still valid. Expiry, revocation, the event ending
 *     and co-attendance are all decided server-side on the read; this screen
 *     only renders the refusal it was given.
 *   • Whether Follow / Connect may be offered. `actions.can_follow` /
 *     `can_message` are rendered as sent — never re-derived from trust or
 *     verification.
 */
import React from 'react';
import { View, Text, StyleSheet, useWindowDimensions } from 'react-native';
import { router } from 'expo-router';
import { Clock, CloudOff, MessageCircle, RotateCcw, ShieldAlert, Ticket, UserPlus, type LucideIcon } from 'lucide-react-native';
import { brand, displayText, voice } from '../../theme/brand.ts';
import { cityCode } from '../../lib/visuals/cityPhotos.ts';
import { PassportEmpty } from '../../components/passport/PassportEmpty.tsx';
import { avatarImageUri } from '../../lib/avatarImageUri.ts'; // PRIV-FIX-3 (census-telegraph §97): an avatar is Portava storage or nothing
import { handleUnderName, primaryIdentityText } from '../../lib/displayIdentity.ts';
import { BOOK_PAD, BookPage, BookWaiting } from './book.tsx';
import { Pass } from './pass.tsx';
import { resolveEventPassport, type EventPassportProjectionView } from './eventPassport.ts';
import { shareRemainingLabel } from './eventPassportShareUtils.ts';

interface Props {
  token?: string;
  /** Test seam: skip the network and render this state directly. */
  initialState?: ScreenState;
}

export type ScreenState =
  | { kind: 'loading' }
  | { kind: 'ready'; passport: EventPassportProjectionView; expiresAt: string }
  | { kind: 'unavailable'; message: string }
  /** The server could not check (5xx / network) — retryable, NOT a refusal. */
  | { kind: 'failed' }
  | { kind: 'disabled' };

/**
 * Every refusal renders as the SAME neutral message: an expired share, a revoked
 * one, an unknown token and "you are not at this event" all land here.
 *
 * SCOPE OF THIS INVARIANT — it is enforced HERE, on the screen, not by the API.
 * `sendEventShareRefusal` (artifacts/api-server/src/routes/passport.ts) does
 * distinguish them on the wire: 404 for an unknown token, and three separate
 * 403 messages for revoked / expired / not-at-the-event. This screen
 * deliberately collapses all of that into one line so the rendered surface is
 * not an oracle for whether a given person minted a share for a given event.
 *
 * That layering is intentional rather than an oversight: reaching any of those
 * responses at all requires BOTH an authenticated caller and possession of a
 * 48-hex token, so the API's extra detail is only ever told to someone who
 * already holds the handle — while an operator debugging a refusal still gets a
 * usable reason. If the API is ever made uniform, this comment (and the
 * server's refusal table) must move together.
 */
const REFUSAL_COPY = 'This event Passport is not available.';

export default function EventPassportScreen({ token, initialState }: Props) {
  const [state, setState] = React.useState<ScreenState>(initialState ?? { kind: 'loading' });
  const [attempt, setAttempt] = React.useState(0);

  React.useEffect(() => {
    if (initialState) return;
    let cancelled = false;
    if (!token) {
      setState({ kind: 'unavailable', message: REFUSAL_COPY });
      return;
    }
    (async () => {
      const res = await resolveEventPassport(token);
      if (cancelled) return;
      if (res.ok && !res.enabled) { setState({ kind: 'disabled' }); return; }
      // An outage is not a refusal: "only for people at the event" would be a
      // false statement to an attendee whose request simply did not get through.
      if (!res.ok && res.outage) { setState({ kind: 'failed' }); return; }
      if (!res.ok || !res.data) { setState({ kind: 'unavailable', message: REFUSAL_COPY }); return; }
      setState({
        kind: 'ready',
        passport: res.data.passport,
        expiresAt: res.data.share.expiresAt,
      });
    })();
    return () => { cancelled = true; };
  }, [token, initialState, attempt]);

  const goBack = React.useCallback(() => {
    if (router.canGoBack?.()) router.back();
    else router.replace('/(tabs)/passport' as any);
  }, []);

  return (
    <BookPage name="Event Passport" lead="At the same" accent="event" onBack={goBack} backLabel="Back">
      {state.kind === 'loading' && <BookWaiting label="Loading this event Passport" tall={380} rows={0} />}

      {state.kind === 'disabled' && (
        <View style={s.state}><PassportEmpty icon={Ticket} title="Event Passports are not available yet." /></View>
      )}

      {state.kind === 'unavailable' && (
        <View style={s.state}>
          <PassportEmpty
            icon={ShieldAlert} title={state.message}
            body="Event Passports are only for people at the event, and they expire when it ends."
          />
        </View>
      )}

      {state.kind === 'failed' && (
        <View style={s.state}>
          <PassportEmpty
            icon={CloudOff} title="Couldn't load this event Passport." body="Check your connection and try again."
            action={{
              label: 'Try again', accessibilityLabel: 'Try loading this event Passport again', icon: RotateCcw,
              onPress: () => { setState({ kind: 'loading' }); setAttempt((n) => n + 1); },
            }}
          />
        </View>
      )}

      {state.kind === 'ready' && (
        <EventPassportBody passport={state.passport} expiresAt={state.expiresAt} />
      )}
    </BookPage>
  );
}

export function EventPassportBody({
  passport,
  expiresAt,
}: {
  passport: EventPassportProjectionView;
  expiresAt: string;
}) {
  'use no memo'; const remaining = shareRemainingLabel({ expiresAt });
  const restricted = Boolean(passport.restricted); const who = { name: passport.identity.firstName, handle: passport.identity.handle };
  const { width } = useWindowDimensions();
  const portrait = avatarImageUri(passport.identity.avatarUrl);
  return (
    <View style={s.body}>
      <Pass
        width={Math.min(width, 520) - 24} ground={brand.paper} ink
        name={primaryIdentityText(who)} verified={passport.identity.verified}
        handle={handleUnderName(who)} home={passport.identity.homeCountry}
        portrait={portrait} portraitLabel={`${primaryIdentityText(who)}'s photo`}
        words={passport.intents}
      >
        <View style={s.stub}>
          {passport.atEventCity ? (
            <View>
              <Text style={s.code} aria-hidden maxFontSizeMultiplier={1.2}>{cityCode(passport.atEventCity)}</Text>
              {/* Broad city only — §23/TABLE 25 forbid a venue or a coordinate. */}
              <Text style={s.where}>At this event · {passport.atEventCity}</Text>
            </View>
          ) : null}

          {remaining ? (
            <View style={s.time}>
              <Clock size={18} color={brand.onInk} strokeWidth={2.2} />
              {/* §31: the share is explicitly temporary, and says so. */}
              <Text style={s.timeText}>Shared for this event · {remaining}</Text>
            </View>
          ) : null}
        </View>
      </Pass>

      {restricted ? (
        <Text style={s.closed}>This traveler is not available to you right now.</Text>
      ) : (
        <View style={s.offers}>
          {passport.actions.can_follow ? <Offer icon={UserPlus} label="Follow" /> : null}
          {passport.actions.can_message ? <Offer icon={MessageCircle} label="Message" /> : null}
        </View>
      )}
    </View>
  );
}

/** What the server says is open between the two. It is told here, not done: there is nothing to press. */
const Offer = ({ icon: Icon, label }: { icon: LucideIcon; label: string }) => (
  <View style={s.offer}>
    <Icon size={20} color={brand.strong} strokeWidth={2.3} />
    <Text style={s.offerText}>{label}</Text>
  </View>
);

const s = StyleSheet.create({
  state: { paddingTop: 22 },
  body: { width: '100%', maxWidth: 520, alignSelf: 'center', paddingHorizontal: 12, paddingTop: 20 },
  stub: { gap: 16, paddingTop: 4 },
  code: { ...displayText(76), color: brand.paper },
  where: { ...voice.card, color: brand.paper },
  time: { flexDirection: 'row', alignItems: 'center', gap: 9 },
  timeText: { flex: 1, fontSize: 16, lineHeight: 22, fontWeight: '600', letterSpacing: -0.25, color: brand.onInk },
  closed: { ...voice.card, color: brand.ink, paddingHorizontal: BOOK_PAD - 12, paddingTop: 24 },
  offers: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 24, rowGap: 8, paddingHorizontal: BOOK_PAD - 12, paddingTop: 22 },
  offer: { flexDirection: 'row', alignItems: 'center', gap: 9 },
  offerText: { ...voice.card, color: brand.ink },
});
