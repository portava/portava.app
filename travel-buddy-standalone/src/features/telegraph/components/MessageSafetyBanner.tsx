/**
 * Telegraph §22 — the traveller-facing half of the travel scam signals.
 *
 * The server computes `safetySignals` for the RECIPIENT of a message and never
 * for its sender (`domain/telegraph/policies/travelScamSignals.ts`). This is
 * what a traveller actually sees: a short, specific, dismissible note under a
 * message, saying what pattern was recognised and what to do about it.
 *
 * THE COPY IS A QUESTION, NOT AN ACCUSATION
 * =========================================
 * Every one of the six families has an innocent reading. A friend really does
 * sometimes say "I lost my card, can you send me money"; a hostel owner really
 * does sometimes ask you to book directly. A banner that said "THIS IS A SCAM"
 * would be wrong often, would be resented when it was wrong, and would be
 * ignored by the time it was right. So the copy names the pattern and asks the
 * one question that defeats the scam — "check who you are talking to another
 * way" — and the person decides.
 *
 * DISMISSIBLE, AND IT STAYS DISMISSED PER MESSAGE
 * ===============================================
 * A warning that cannot be dismissed is a warning that gets scrolled past. It
 * dismisses per message id and only for this mount; nothing is persisted,
 * because a persisted dismissal across sessions would let one accidental tap
 * silence a warning the person would want back on a second read.
 *
 * RENDERS NOTHING when there is nothing to say. The server omits the field
 * entirely on a clean message, so the common case costs one null check.
 */
import React, { useState } from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { ShieldAlert, X } from 'lucide-react-native';

import { color, radius, space, typography } from '../../../theme/tokens.ts'; import { useTelegraphTheme, type TelegraphPalette } from '../theme/telegraphTheme.ts';
import type { MessageSafetySignals, ScamFamily, SignalSeverity } from '../types/index.ts'; import { formatList, tr } from '../../../i18n/index.ts';

/** What each family is, in one line a traveller can act on. */
const FAMILY_COPY: Record<ScamFamily, { title: string; advice: string }> = {
  OFF_PLATFORM_PAYMENT: {
    title: tr('telegraph.asksPayOutsidePortava'),
    advice: tr('telegraph.paymentsMadeOutsideAppHaveNoBooking'),
  },
  FAKE_TAXI: {
    title: tr('telegraph.unofficialRideOffer'),
    advice: tr('telegraph.useOfficialRankMeteredAppAgreePrice'),
  },
  VISA_HELP: {
    title: tr('telegraph.visaHelpPromisesOutcome'),
    advice: tr('telegraph.noOneCanGuaranteeVisaCheckOfficial'),
  },
  TICKET_RESALE: {
    title: tr('telegraph.privateTicketResale'),
    advice: tr('telegraph.aTransferredScreenshotNotTicketBuyThrough'),
  },
  FAKE_HOTEL: {
    title: tr('telegraph.asksBookDepositDirectly'),
    advice: tr('telegraph.bookThroughPlatformFoundThemSoThere'),
  },
  URGENT_MONEY_REQUEST: {
    title: tr('telegraph.urgentRequestForMoney'),
    advice: tr('telegraph.contactPersonAnotherWayCallDifferent'),
  },
};

const LINK_COPY: Record<string, string> = {
  SHORTENER: tr('telegraph.linkShortener'),
  PUNYCODE_HOST: tr('telegraph.linkLookAlikeCharacters'),
  MIXED_SCRIPT_HOST: tr('telegraph.linkMixedAlphabets'),
  IP_LITERAL_HOST: tr('telegraph.linkBareIpAddress'),
  CREDENTIALS_IN_URL: tr('telegraph.linkWithPassword'),
  LOOKALIKE_OFFICIAL_HOST: tr('telegraph.linkLooksLikePortava'),
  NON_HTTPS: tr('telegraph.linkUnencrypted'),
};

const severityStyle = (p: TelegraphPalette, dark = p.scheme === 'dark'): Record<SignalSeverity, { bg: string; border: string; fg: string }> => ({ // census T123/T124: each tone per scheme; a scam WARNING is safety, so the vermilion family, at a shade that reads as text (#C43B23 is the app's AA vermilion; the old #E5391C was 3.6:1)
  notice: { bg: dark ? p.chipFill : '#F3F2EE', border: p.haze, fg: p.mute },
  caution: { bg: dark ? '#3A3016' : '#FDF6E7', border: dark ? '#6B5A1E' : '#EBD9A8', fg: dark ? '#F2C66D' : color.warn },
  warning: { bg: dark ? '#3A1F1F' : '#FDEDEA', border: dark ? '#6B2B2B' : '#F4C4B8', fg: dark ? '#FF8A73' : '#C43B23' },
});

export interface MessageSafetyBannerProps {
  messageId: string;
  signals: MessageSafetySignals | null | undefined;
  /** Optional: opens the thread's existing report/block sheet. */
  onReport?: () => void;
}

export function MessageSafetyBanner({ messageId, signals, onReport }: MessageSafetyBannerProps) {
  const [dismissed, setDismissed] = useState(false);
  const { palette, styles: s } = useTelegraphTheme(makeStyles);

  if (!signals || dismissed) return null;
  const hasContent = (signals.scam?.length ?? 0) > 0 || (signals.links?.length ?? 0) > 0;
  if (!hasContent) return null;

  const severity: SignalSeverity = signals.severity ?? 'caution';
  const tone = severityStyle(palette)[severity];

  const linkNotes = (signals.links ?? [])
    .flatMap((l) => l.findings.filter((f) => LINK_COPY[f]).map((f) => LINK_COPY[f]!))
    .filter((v, i, a) => a.indexOf(v) === i)
    .slice(0, 2);

  return (
    <View
      testID={`safety-banner-${messageId}`}
      accessibilityRole="alert"
      style={[s.wrap, { backgroundColor: tone.bg, borderColor: tone.border }]}
    >
      <View style={s.headerRow}>
        <ShieldAlert size={15} color={tone.fg} />
        <Text style={[s.heading, { color: tone.fg }]} numberOfLines={2}>
          {signals.scam.length > 0
            ? FAMILY_COPY[signals.scam[0]!.family].title
            : tr('telegraph.checkLinkBeforeTap')}
        </Text>
        <Pressable
          testID={`safety-banner-dismiss-${messageId}`}
          accessibilityLabel={tr('telegraph.dismissSafetyNote')}
          hitSlop={10}
          onPress={() => setDismissed(true)}
          style={s.dismiss}
        >
          <X size={13} color={palette.mute} />
        </Pressable>
      </View>

      {signals.scam.slice(0, 2).map((sig) => (
        <Text key={sig.family} testID={`safety-advice-${sig.family}`} style={s.advice}>
          {FAMILY_COPY[sig.family].advice}
        </Text>
      ))}

      {linkNotes.length > 0 && (
        <Text testID={`safety-link-note-${messageId}`} style={s.advice}>
          {tr('telegraph.thisMessageContains', { linkNotes: formatList(linkNotes) })}
        </Text>
      )}

      {onReport && (
        <Pressable
          testID={`safety-banner-report-${messageId}`}
          accessibilityRole="button"
          onPress={onReport}
          hitSlop={8}
          style={s.reportBtn}
        >
          <Text style={[s.reportText, { color: tone.fg }]}>{tr('telegraph.reportThisMessage')}</Text>
        </Pressable>
      )}
    </View>
  );
}

const makeStyles = (p: TelegraphPalette) => StyleSheet.create({
  wrap: {
    borderWidth: 1,
    borderRadius: radius.sm,
    paddingVertical: space.sm,
    paddingHorizontal: space.md,
    marginTop: space.xs,
    gap: space.xs,
    maxWidth: 300,
  },
  headerRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  heading: { ...(typography.label as object), flex: 1 },
  dismiss: { padding: 2 },
  advice: { ...(typography.caption as object), color: p.mute },
  reportBtn: { alignSelf: 'flex-start', paddingTop: 2 },
  reportText: { ...(typography.caption as object), textDecorationLine: 'underline' },
});

export default MessageSafetyBanner;
