import React from 'react';
import { ScrollView, StyleSheet } from 'react-native';
import { brand } from '../../theme/brand.ts';
import { usePlainBottomInset } from '../../hooks/useBottomInset.ts';
import type { SafeReturnSession } from '../../services/safeReturn.ts';
import { ActiveSafeReturnCard } from './ActiveSafeReturnCard.tsx';
import { MissedCheckinPrompt } from './MissedCheckinPrompt.tsx';

interface Props {
  /** The person's own running timer, or null. */
  session: SafeReturnSession | null;
  /** The page below shows the card in a place of its own. */
  cardOnPage: boolean;
  asking: boolean;
  onAskingClosed: () => void;
  onUpdated: (session: SafeReturnSession) => void;
  onEnded: (timerId: string) => void;
  children: React.ReactNode;
}

/**
 * Keeps the person's own Safe Return timer in reach whatever the page shows: the trip, a loading
 * sign, or that the trip is private, gone or unreadable. Ending or extending a timer needs no trip.
 * Return it from every branch of a page, so that a missed check-in stays one open question while
 * the page changes underneath. It says nothing about the trip. It adds no view around the page,
 * whose own outer view (flex: 1) leaves the card its room below.
 */
export function SafeReturnFrame({ session, cardOnPage, asking, onAskingClosed, onUpdated, onEnded, children }: Props) {
  const bottom = usePlainBottomInset();
  return (
    <>
      {children}
      {session && !cardOnPage ? (
        <ScrollView keyboardShouldPersistTaps="handled" style={styles.card} contentContainerStyle={[styles.cardIn, { paddingBottom: bottom }]}>
          <ActiveSafeReturnCard session={session} onSessionEnded={onEnded} onSessionUpdated={onUpdated} />
        </ScrollView>
      ) : null}
      {session?.status === 'missed' ? (
        <MissedCheckinPrompt visible={asking} session={session} onDismiss={onAskingClosed} onSafe={onEnded} onExtended={onUpdated} />
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  card: { flexGrow: 0, maxHeight: '60%', backgroundColor: brand.paper },
  cardIn: { width: '100%', maxWidth: 720, alignSelf: 'center', paddingHorizontal: 16 },
});
