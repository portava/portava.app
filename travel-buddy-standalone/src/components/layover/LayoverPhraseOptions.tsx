import React, { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { LayoverPhraseSet } from '../../services/layover.ts';
import { SmallButton } from '../ui/SmallButton.tsx';
import { lay } from './layoverKit.tsx';
export function LayoverPhraseOptions({ set }: { set: LayoverPhraseSet }) {
  const [language, choose] = useState(set.language);
  const options = set.languageOptions ?? [], current = options.find(o => o.language === language) ?? options[0];
  if (!current) return null;
  return <View testID="layover-phrase-language-options" style={styles.box}>
    {options.length > 1 ? <Text style={lay.quiet}>Choose a language. Other local languages may not be included.</Text> : null}
    {options.length > 1 ? <View style={lay.row}>{options.map(o => <SmallButton key={o.language} label={o.languageName} selected={o.language === current.language} onPress={() => choose(o.language)} testID={`layover-phrase-language-${o.language}`} />)}</View> : null}
    <Text style={lay.lead}>Phrases in {current.languageName}</Text>
    {current.phrases.map(p => <View key={p.key} testID={`layover-cached-plan-phrase-${p.key}`}><Text style={styles.local}>{p.local}</Text><Text style={lay.quiet}>{p.english}</Text></View>)}
    {current.stops.map((s, i) => <View key={`${i}:${s.stopTitle}`} style={styles.stop}><Text style={lay.label}>{s.stopTitle}</Text>{s.phrases.map(p => <View key={p.key} testID={`layover-stop-phrase-${i}-${p.key}`}><Text style={styles.local}>{p.local}</Text><Text style={lay.quiet}>{p.english}</Text></View>)}</View>)}
    <Text style={lay.quiet}>Place names are unchanged. Native-speaker review is pending.</Text>
  </View>;
}
const styles = StyleSheet.create({
  box: { gap: 12 }, stop: { ...lay.entry, gap: 10 },
  // Held up to somebody at a counter: large.
  local: { ...lay.title, flex: undefined },
});
