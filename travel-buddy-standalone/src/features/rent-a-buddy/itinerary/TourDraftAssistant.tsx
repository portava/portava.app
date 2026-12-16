import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { color, radius, space, type as textStyle } from '../../../theme/tokens.ts';
import { draftTourStops, readDraftLandmarks } from './tourDraft.ts';
import type { TourStop } from './types.ts';

interface DraftProps {
  durationMinutes: number;
  remainingStops?: number;
  onApply: (stops: TourStop[]) => void;
}

export function TourDraftAssistant({ durationMinutes, remainingStops = 20, onApply }: DraftProps) {
  const [step, setStep] = useState<'closed' | 'names' | 'review'>('closed');
  const [text, setText] = useState('');
  const [focus, setFocus] = useState<number | null>(null);
  const [highlights, setHighlights] = useState<Record<number, string>>({});
  const [error, setError] = useState('');
  const { names, error: validation } = readDraftLandmarks(text, remainingStops);
  const { stops, between } = draftTourStops(names, durationMinutes, focus, highlights);

  function review() {
    if (validation) { setError(validation); return; }
    setError('');
    setStep('review');
  }
  function apply() {
    if (validation) { setStep('names'); setError(validation); return; }
    onApply(stops);
    setText(''); setFocus(null); setHighlights({}); setStep('closed');
  }

  if (step === 'closed') return (
    <Pressable accessibilityRole="button" disabled={remainingStops < 1} accessibilityState={{ disabled: remainingStops < 1 }}
      style={styles.launch} onPress={() => setStep('names')}>
      <Text style={styles.launchText}>Draft from landmarks</Text>
    </Pressable>
  );
  return (
    <View style={styles.panel}>
      <View style={styles.row}>
        <Text accessibilityRole="header" style={styles.heading}>{step === 'names' ? 'Build your route' : 'Review your draft'}</Text>
        <Pressable accessibilityRole="button" onPress={() => setStep('closed')} style={styles.smallButton}><Text style={styles.link}>Close</Text></Pressable>
      </View>
      {step === 'names' ? <>
        <Text style={styles.body}>Enter one landmark per line in visiting order.</Text>
        <TextInput accessibilityLabel="Landmarks in visiting order" multiline value={text}
          autoCapitalize="words" placeholder={'Town square\nMarket hall\nRiver overlook'} placeholderTextColor={color.mute}
          style={[styles.input, styles.area]} onChangeText={next => { setText(next); setError(''); setFocus(null); setHighlights({}); }} />
        {error ? <Text accessibilityLiveRegion="polite" style={styles.error}>{error}</Text> : null}
        <Pressable accessibilityRole="button" style={styles.primary} onPress={review}><Text style={styles.primaryText}>Build draft</Text></Pressable>
      </> : <>
        <Text style={styles.body}>{between ? `${between} minutes are set aside between stops. ` : ''}{stops.length > 1 && stops[0].minutes ? 'Tap a stop to give it more time and add a highlight.' : 'Tap a landmark to add a highlight.'}</Text>
        {stops.map((stop, index) => (
          <View key={index}>
            <Pressable accessibilityRole="button" accessibilityState={{ selected: focus === index }}
              accessibilityLabel={`${stop.landmark}${stop.minutes ? ', ' + stop.minutes + ' minutes' : ''}`}
              style={[styles.stop, focus === index && styles.selected]} onPress={() => setFocus(focus === index ? null : index)}>
              <Text style={styles.index}>{index + 1}</Text><Text style={styles.name}>{stop.landmark}</Text>
              {stop.minutes ? <Text style={styles.time}>{stop.minutes} min</Text> : null}
            </Pressable>
            {focus === index && <TextInput accessibilityLabel={`Highlight for ${stop.landmark}`}
              placeholder="What will guests see here?" placeholderTextColor={color.mute} maxLength={180}
              value={highlights[index] ?? ''} onChangeText={next => setHighlights(previous => ({ ...previous, [index]: next }))}
              style={styles.input} />}
          </View>
        ))}
        <Text style={styles.hint}>Choose the landmarks customers can preview in the itinerary editor.</Text>
        <View style={styles.row}>
          <Pressable accessibilityRole="button" style={styles.smallButton} onPress={() => setStep('names')}><Text style={styles.link}>Edit names</Text></Pressable>
          <Pressable accessibilityRole="button" style={styles.primary} onPress={apply}><Text style={styles.primaryText}>Add to itinerary</Text></Pressable>
        </View>
      </>}
    </View>
  );
}

const styles = StyleSheet.create({
  launch: { alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center', paddingHorizontal: space.md, borderWidth: 1, borderColor: color.deep, borderRadius: radius.sm },
  launchText: { ...textStyle.bodyStrong, color: color.deep },
  panel: { gap: space.md, padding: space.lg, backgroundColor: color.paperRaised, borderRadius: radius.md, borderWidth: 1, borderColor: color.haze },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: space.sm },
  heading: { ...textStyle.heading, color: color.ink }, body: { ...textStyle.body, color: color.ink },
  smallButton: { minHeight: 44, justifyContent: 'center' }, link: { ...textStyle.bodyStrong, color: color.deep },
  input: { ...textStyle.body, color: color.ink, borderColor: color.mute, borderWidth: 1, borderRadius: radius.sm, padding: space.md, marginTop: space.xs },
  area: { minHeight: 106, textAlignVertical: 'top' },
  primary: { minHeight: 44, alignSelf: 'flex-start', justifyContent: 'center', backgroundColor: color.deep, borderRadius: radius.sm, paddingHorizontal: space.lg },
  primaryText: { ...textStyle.bodyStrong, color: color.onInk }, error: { ...textStyle.small, color: color.signalStrong },
  stop: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 48, paddingHorizontal: space.md, borderWidth: 1, borderColor: color.haze, borderRadius: radius.sm },
  selected: { borderColor: color.deep }, index: { ...textStyle.small, color: color.deep }, name: { ...textStyle.bodyStrong, flex: 1, color: color.ink },
  time: { ...textStyle.small, color: color.deep }, hint: { ...textStyle.small, color: color.mute },
});
