/**
 * LayoverEndSheet — how this layover ended, and whether to keep a stamp of it.
 *
 * ── WHY THIS IS NOT A ConfirmSheet, AND NOT AN Alert ─────────────────────────
 * Closing a layover carries TWO independent answers (census L19, L162):
 *
 *   1. the OUTCOME — "I made my flight" is `completed`, "ending early" is
 *      `cancelled`. Until this sheet existed the client sent neither: every
 *      close was recorded as an abandonment, including a traveller who came
 *      back and boarded.
 *   2. the ELECTION — whether a durable `passport_stamps` row is written for
 *      the city. The app used to mint one at session CREATION, for a city
 *      nobody had been to yet, with nothing asked and nothing that removed it.
 *
 * `ConfirmSheet` carries one yes/no and `Alert.alert` would need a second
 * chained dialog, which presents two independent decisions as one. So this is
 * its own sheet, and — unlike the rest of this surface — it is used on NATIVE
 * as well as web: the platform idiom argument applies to a confirmation, and
 * this is a form.
 *
 * THE ELECTION DEFAULTS TO OFF and is only offered on the `completed` branch.
 * A pre-ticked box is not a choice, and a stamp for a layover the traveller
 * abandoned is the artifact the census objected to in the first place.
 */
import React, { useState } from 'react';
import { View, Text, Pressable, Modal, StyleSheet } from 'react-native';
import { Check, PlaneTakeoff, XCircle } from 'lucide-react-native';
import { color, space, radius, type as t } from '../../theme/tokens.ts'; import { tr } from '../../i18n/index.ts'; import { trx } from '../../i18n/rich.ts';

export interface LayoverEndSheetProps {
  visible: boolean;
  /** City the stamp would carry. `null` hides the election — there is nothing to stamp. */
  stampCity: string | null;
  busy?: boolean;
  onCancel: () => void;
  onEnd: (choice: { outcome: 'completed' | 'cancelled'; passportStamp: boolean; keepMemory: boolean; makePostcard?: boolean }) => void; // makePostcard: census-layover L275, the postcard half
}

export function LayoverEndSheet({ visible, stampCity, busy = false, onCancel, onEnd }: LayoverEndSheetProps) {
  const [keepStamp, setKeepStamp] = useState(false); const [keepMemory, setKeepMemory] = useState(false); const [makePostcard, setMakePostcard] = useState(false); // census L275: a third, independent answer; makePostcard is the fourth (census-layover L275, the postcard half)

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onCancel}>
      <Pressable accessible={false} style={styles.backdrop} onPress={onCancel}>
        <Pressable accessible={false} style={styles.sheet} onPress={(e) => e.stopPropagation()} testID="layover-end-sheet">
          <Text style={styles.title}>{tr('layover.howDidLayoverEnd')}</Text>
          <Text style={styles.body}>{tr('layover.yourPlanStaysSavedHistoryEitherWay')}</Text>

          {stampCity && (
            <Pressable
              style={styles.electionRow}
              onPress={() => setKeepStamp((v) => !v)}
              accessibilityRole="checkbox"
              accessibilityState={{ checked: keepStamp }}
              testID="layover-end-stamp-election"
            >
              <View style={[styles.checkbox, keepStamp && styles.checkboxOn]}>
                {keepStamp ? <Check size={13} color={color.paper} /> : null}
              </View>
              <Text style={styles.electionText}>
                {trx('layover.addToMyPassport', { stampCity, text: <Text style={styles.electionHint}>{tr('layover.onlyIfMadeFlightOffDefault')}</Text> })
}
              </Text>
            </Pressable>
          )}

          {/*
            census-layover L275 — Layover spec §25: "convert a COMPLETED session
            into an optional stamp/postcard/memory". A THIRD answer, independent
            of the stamp: a private, unpublished Memory of the layover (city,
            country and the window — never a coordinate). Same rules as the
            stamp: off by default, only sent on the completed branch.
          */}
          <Pressable
            style={styles.electionRow}
            onPress={() => setKeepMemory((v) => !v)}
            accessibilityRole="checkbox"
            accessibilityState={{ checked: keepMemory }}
            testID="layover-end-memory-election"
          >
            <View style={[styles.checkbox, keepMemory && styles.checkboxOn]}>
              {keepMemory ? <Check size={13} color={color.paper} /> : null}
            </View>
            <Text style={styles.electionText}>
              {trx('layover.keepPrivateMemoryLayover', { text: <Text style={styles.electionHint}>{tr('layover.onlyCanSeeUntilShareOffDefault')}</Text> })
}
            </Text>
          </Pressable>

          {/*
            census-layover L275 — the POSTCARD half of §25. Not a write: a ticked
            box opens the ordinary postcard composer once the server has recorded
            the layover as completed. The postcard carries the layover's city and
            country only, and claims no presence (routes/postcards.ts, tail).
          */}
          <Pressable
            style={styles.electionRow}
            onPress={() => setMakePostcard((v) => !v)}
            accessibilityRole="checkbox"
            accessibilityState={{ checked: makePostcard }}
            testID="layover-end-postcard-election"
          >
            <View style={[styles.checkbox, makePostcard && styles.checkboxOn]}>
              {makePostcard ? <Check size={13} color={color.paper} /> : null}
            </View>
            <Text style={styles.electionText}>
              {trx('layover.makePostcardLayover', { text: <Text style={styles.electionHint}>{tr('layover.opensPostcardComposerAfterEndOffDefault')}</Text> })
}
            </Text>
          </Pressable>

          <Pressable
            style={[styles.btn, styles.primary, busy && styles.btnDisabled]}
            onPress={() => onEnd({ outcome: 'completed', passportStamp: keepStamp, keepMemory, makePostcard })}
            disabled={busy}
            accessibilityRole="button"
            testID="layover-end-completed"
          >
            <PlaneTakeoff size={15} color={color.paper} />
            <Text style={styles.primaryText}>{busy ? tr('layover.ending') : tr('layover.iMadeMyFlight')}</Text>
          </Pressable>

          <Pressable
            style={[styles.btn, busy && styles.btnDisabled]}
            onPress={() => onEnd({ outcome: 'cancelled', passportStamp: false, keepMemory: false, makePostcard: false })}
            disabled={busy}
            accessibilityRole="button"
            testID="layover-end-cancelled"
          >
            <XCircle size={15} color={color.signalDim} />
            <Text style={styles.destructiveText}>{tr('layover.imEndingItEarly')}</Text>
          </Pressable>

          <Pressable style={styles.btn} onPress={onCancel} accessibilityRole="button" testID="layover-end-keep-going">
            <Text style={styles.cancelText}>{tr('layover.keepGoing')}</Text>
          </Pressable>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop:  { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'flex-end' },
  sheet:     { backgroundColor: color.paperRaised, borderTopLeftRadius: radius.lg, borderTopRightRadius: radius.lg, padding: space.lg, gap: space.sm },
  title:     { ...t.heading, color: color.ink },
  body:      { ...t.small, color: color.mute },

  electionRow:  { flexDirection: 'row', alignItems: 'flex-start', gap: space.sm, backgroundColor: color.paper, borderRadius: radius.md, padding: space.md, marginTop: space.xs },
  checkbox:     { width: 20, height: 20, borderRadius: 6, borderWidth: 1, borderColor: color.haze, alignItems: 'center', justifyContent: 'center' },
  checkboxOn:   { backgroundColor: color.deep, borderColor: color.deep },
  electionText: { ...t.small, color: color.ink, flex: 1 },
  electionHint: { ...t.stamp, color: color.faint },

  btn:        { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.sm, paddingVertical: space.md, borderRadius: radius.md },
  btnDisabled:{ opacity: 0.5 },
  primary:    { backgroundColor: color.deep },
  primaryText:{ ...t.bodyStrong, color: color.paper, flexShrink: 1 },
  destructiveText: { ...t.bodyStrong, color: color.signalDim, flexShrink: 1 },
  cancelText: { ...t.body, color: color.mute },
});
