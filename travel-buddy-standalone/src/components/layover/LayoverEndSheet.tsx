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
import { View, Text, Pressable, ScrollView, StyleSheet } from 'react-native'; import { Modal } from '../ui/Modal.tsx';
import { Check, PlaneTakeoff } from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { brand, voice } from '../../theme/brand.ts'; import { webState } from '../../lib/spokenOnWeb.ts';
import { DANGER, sheet } from '../ui/formKit.tsx';
import { lay, press } from './layoverKit.tsx';

export interface LayoverEndSheetProps {
  visible: boolean;
  /** City the stamp would carry. `null` hides the election — there is nothing to stamp. */
  stampCity: string | null;
  busy?: boolean;
  onCancel: () => void;
  onEnd: (choice: { outcome: 'completed' | 'cancelled'; passportStamp: boolean; keepMemory: boolean; makePostcard?: boolean }) => void; // makePostcard: census-layover L275, the postcard half
}

export function LayoverEndSheet({ visible, stampCity, busy = false, onCancel, onEnd }: LayoverEndSheetProps) {
  const insets = useSafeAreaInsets();
  const [keepStamp, setKeepStamp] = useState(false); const [keepMemory, setKeepMemory] = useState(false); const [makePostcard, setMakePostcard] = useState(false); // census L275: a third, independent answer; makePostcard is the fourth (census-layover L275, the postcard half)

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onCancel}>
      <Pressable accessible={false} style={styles.backdrop} onPress={onCancel}>
        <Pressable accessible={false} style={[sheet.body, styles.sheet, { paddingBottom: insets.bottom + 18 }]} onPress={(e) => e.stopPropagation()} testID="layover-end-sheet">
          {/* On a small phone, or in large print, the questions scroll and the three answers stay in sight. */}
          <ScrollView style={styles.scroll} contentContainerStyle={styles.questions} alwaysBounceVertical={false}>
          <Text accessibilityRole="header" style={styles.title}>How did this layover end?</Text>
          <Text style={styles.body}>Your plan stays saved in your history either way.</Text>

          {stampCity && (
            <Pressable
              style={press(styles.electionRow)}
              onPress={() => setKeepStamp((v) => !v)}
              accessibilityRole="checkbox"
              accessibilityState={{ checked: keepStamp }} {...webState({ checked: keepStamp }, 'checkbox')}
              testID="layover-end-stamp-election"
            >
              <View style={[styles.checkbox, keepStamp && styles.checkboxOn]}>
                {keepStamp ? <Check size={19} strokeWidth={3} color={brand.paper} /> : null}
              </View>
              <Text style={styles.electionText}>
                Add {stampCity} to my Passport{'\n'}
                <Text style={styles.electionHint}>Only if you made your flight. Off by default.</Text>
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
            style={press(styles.electionRow)}
            onPress={() => setKeepMemory((v) => !v)}
            accessibilityRole="checkbox"
            accessibilityState={{ checked: keepMemory }} {...webState({ checked: keepMemory }, 'checkbox')}
            testID="layover-end-memory-election"
          >
            <View style={[styles.checkbox, keepMemory && styles.checkboxOn]}>
              {keepMemory ? <Check size={19} strokeWidth={3} color={brand.paper} /> : null}
            </View>
            <Text style={styles.electionText}>
              Keep a private Memory of this layover{'\n'}
              <Text style={styles.electionHint}>Only you can see it until you share it. Off by default.</Text>
            </Text>
          </Pressable>

          {/*
            census-layover L275 — the POSTCARD half of §25. Not a write: a ticked
            box opens the ordinary postcard composer once the server has recorded
            the layover as completed. The postcard carries the layover's city and
            country only, and claims no presence (routes/postcards.ts, tail).
          */}
          <Pressable
            style={press(styles.electionRow)}
            onPress={() => setMakePostcard((v) => !v)}
            accessibilityRole="checkbox"
            accessibilityState={{ checked: makePostcard }} {...webState({ checked: makePostcard }, 'checkbox')}
            testID="layover-end-postcard-election"
          >
            <View style={[styles.checkbox, makePostcard && styles.checkboxOn]}>
              {makePostcard ? <Check size={19} strokeWidth={3} color={brand.paper} /> : null}
            </View>
            <Text style={styles.electionText}>
              Make a postcard of this layover{'\n'}
              <Text style={styles.electionHint}>Opens the postcard composer after you end it. Off by default.</Text>
            </Text>
          </Pressable>
          </ScrollView>

          <Pressable
            style={press(lay.main, styles.first, busy && lay.off)}
            onPress={() => onEnd({ outcome: 'completed', passportStamp: keepStamp, keepMemory, makePostcard })}
            disabled={busy}
            accessibilityRole="button"
            testID="layover-end-completed"
          >
            <PlaneTakeoff size={22} strokeWidth={2.3} color={brand.ink} />
            <Text style={lay.mainText}>{busy ? 'Ending…' : 'I made my flight'}</Text>
          </Pressable>

          <Pressable
            style={press(lay.second, lay.soft, busy && lay.off)}
            onPress={() => onEnd({ outcome: 'cancelled', passportStamp: false, keepMemory: false, makePostcard: false })}
            disabled={busy}
            accessibilityRole="button"
            testID="layover-end-cancelled"
          >
            <Text style={styles.destructiveText}>I'm ending it early</Text>
          </Pressable>

          <Pressable style={press(lay.second)} onPress={onCancel} accessibilityRole="button" testID="layover-end-keep-going">
            <Text style={lay.secondText}>Keep going</Text>
          </Pressable>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop:  { flex: 1, backgroundColor: 'rgba(20,20,22,0.55)', justifyContent: 'flex-end' },
  sheet:     { paddingHorizontal: 20, gap: 11, maxHeight: '94%' },
  scroll:    { flexGrow: 0, flexShrink: 1 },
  questions: { gap: 11 },
  title:     { ...voice.section, color: brand.ink },
  body:      { ...lay.quiet, marginBottom: 5 },

  electionRow:  { flexDirection: 'row', alignItems: 'flex-start', gap: 14, backgroundColor: brand.soft, borderRadius: 24, padding: 17 },
  checkbox:     { width: 28, height: 28, borderRadius: 9, borderWidth: 2, borderColor: '#85858D', backgroundColor: brand.paper, alignItems: 'center', justifyContent: 'center' },
  checkboxOn:   { backgroundColor: brand.ink, borderColor: brand.ink },
  electionText: { ...lay.lead, flex: 1 },
  electionHint: { ...lay.quiet, fontWeight: '400' },

  first:      { marginTop: 7 },
  destructiveText: { ...lay.secondText, color: DANGER },
});
