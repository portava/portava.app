/**
 * EventPassportShareCard — the OWNER's side of the temporary event Passport
 * (spec §25 "Share Passport options", §31 "Explicitly expire … event Passport,
 * temporary sharing", Phase 8).
 *
 * Mounted on an event screen. Three states, and the card is deliberately
 * self-effacing in two of them:
 *
 *   • capability off, or the traveler is not attending, or the event is over →
 *     the card renders NOTHING. There is no affordance to press and no error
 *     to read; the server said no and that is the whole answer.
 *   • no live share → a single "Share my Passport here" action.
 *   • live share → the QR (which encodes ONLY the opaque deep link), the
 *     remaining time stated in words, and Revoke.
 *   • the server could not be reached or could not check (an OUTAGE, not a
 *     refusal) → "Couldn't check your event Passport" and Try again. An outage
 *     is never shown as "nothing is shared" (which would offer a Share button
 *     over a share that may be live) and never hides the card as a refusal would.
 *
 * The card never decides who may see the share. It shows the owner what they
 * are sharing and how long for; every resolve is re-checked server-side.
 */
import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { QrCode as QrIcon, Clock, Ban } from 'lucide-react-native';
import { brand, corner, voice } from '../../theme/brand.ts';
import { SettingsButton } from '../../components/settings/SettingsUI.tsx';
import { PassportSecurityPattern } from '../../components/passport/PassportSecurityPattern.tsx';
import { errorCopy } from '../../lib/errorCopy.ts';
import { PassportQrCode } from './PassportQrCode.tsx';
import {
  createEventPassportShare,
  revokeEventPassportShare,
  getMyEventPassportShare,
  type EventPassportShare,
} from './eventPassport.ts';
import { eventPassportDeepLink, isShareLive, shareRemainingLabel } from './eventPassportShareUtils.ts';

export interface EventPassportShareCardProps {
  eventId: string;
  /** Test seam: skip the initial read and start from this state. */
  initialShare?: EventPassportShare | null;
  /** Test seam: skip the initial read entirely. */
  initialAvailable?: boolean;
}

export function EventPassportShareCard({
  eventId,
  initialShare,
  initialAvailable,
}: EventPassportShareCardProps) {
  'use no memo'; const [available, setAvailable] = React.useState<boolean | null>(
    initialAvailable === undefined ? null : initialAvailable,
  );
  const [share, setShare] = React.useState<EventPassportShare | null>(initialShare ?? null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  /** The first read failed as an OUTAGE: we do not know whether a share is live. */
  const [readFailed, setReadFailed] = React.useState(false);
  const [readAttempt, setReadAttempt] = React.useState(0);

  React.useEffect(() => {
    if (initialAvailable !== undefined) return;
    let cancelled = false;
    (async () => {
      const res = await getMyEventPassportShare(eventId);
      if (cancelled) return;
      if (!res.enabled) { setAvailable(false); return; }
      if (!res.ok) {
        if (res.outage) { setReadFailed(true); setAvailable(true); return; }
        setAvailable(false); // a 4xx refusal: nothing this card can offer
        return;
      }
      setReadFailed(false);
      setAvailable(true);
      setShare(res.data);
    })();
    return () => { cancelled = true; };
  }, [eventId, initialAvailable, readAttempt]);

  const onShare = React.useCallback(async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    const res = await createEventPassportShare(eventId);
    setBusy(false);
    if (!res.enabled) { setAvailable(false); return; }
    if (!res.ok && res.outage) {
      // The server could not mint — not a "no". Keep the card and say so.
      setError('Could not share right now. Try again.');
      return;
    }
    if (!res.ok && res.stopped) { setShare(null); setError(errorCopy(res.message, 'Sharing was stopped meanwhile. You can share again.')); return; }
    if (!res.ok || !res.data) {
      // A refusal (not attending, event over) hides the affordance rather than
      // inviting a retry that would be refused identically.
      setAvailable(false);
      setError(null);
      return;
    }
    setShare(res.data);
  }, [busy, eventId]);

  const onRevoke = React.useCallback(async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    const res = await revokeEventPassportShare(eventId);
    setBusy(false);
    if (!res.enabled) { setAvailable(false); return; }
    if (!res.ok) { setError('Could not stop sharing. Try again.'); return; }
    setShare(null);
  }, [busy, eventId]);

  // Nothing to offer: capability off, not attending, or the event is done.
  if (available === false) return null;
  if (available === null) return null; // first read still in flight — draw nothing

  if (readFailed) {
    return (
      <View style={s.card} testID="event-passport-share-card">
        <PassportSecurityPattern color="#3C3C43" size={340} />
        <Text accessibilityRole="header" style={s.title}>Event Passport</Text>
        <Text style={s.error}>Couldn't check your event Passport.</Text>
        <SettingsButton
          tone="paper" label="Try again" accessibilityLabel="Try checking my event Passport again"
          onPress={() => { setReadFailed(false); setAvailable(null); setReadAttempt((n) => n + 1); }}
        />
      </View>
    );
  }

  // §31: a share the client already knows has lapsed is never shown as current.
  const live = isShareLive(share);
  const remaining = shareRemainingLabel(share);

  return (
    <View style={s.card} testID="event-passport-share-card">
      <PassportSecurityPattern color="#3C3C43" size={340} />
      <Text accessibilityRole="header" style={s.title}>Event Passport</Text>

      {live && share ? (
        <>
          {/* White on every side of the code, or a camera finds no edge on the ink. */}
          <View style={s.code}><PassportQrCode value={eventPassportDeepLink(share.token)} size={208} /></View>
          <View style={s.metaRow}>
            <Clock size={18} color={brand.accent} strokeWidth={2.3} />
            <Text style={s.meta}>{remaining}</Text>
          </View>
          <Text style={s.body}>
            Anyone at this event can scan this to see your name, photo and what you are up for.
            It stops working when the event ends.
          </Text>
          <SettingsButton
            tone="paper" icon={Ban} label="Stop sharing" accessibilityLabel="Stop sharing my event Passport"
            onPress={onRevoke} disabled={busy} busy={busy}
          />
        </>
      ) : (
        <>
          <Text style={s.body}>
            Share a temporary Passport with people at this event. It expires when the event
            ends, and you can stop sharing at any time.
          </Text>
          <SettingsButton
            tone="main" icon={QrIcon} label="Share my Passport here" accessibilityLabel="Share my Passport at this event"
            onPress={onShare} disabled={busy} busy={busy}
          />
        </>
      )}

      {error ? <Text style={s.error}>{error}</Text> : null}
    </View>
  );
}

const s = StyleSheet.create({
  card: { borderRadius: corner.card, overflow: 'hidden', backgroundColor: brand.ink, padding: 22, gap: 14 },
  title: { ...voice.section, color: brand.paper },
  body: { fontSize: 16, lineHeight: 23, fontWeight: '500', letterSpacing: -0.25, color: '#E4E4E8' },
  code: { alignSelf: 'center', borderRadius: corner.tile, overflow: 'hidden', backgroundColor: brand.paper, padding: 6 },
  metaRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  meta: { ...voice.card, color: brand.paper, flexShrink: 1 },
  error: { fontSize: 16, lineHeight: 22, fontWeight: '700', letterSpacing: -0.25, color: brand.accent },
});
