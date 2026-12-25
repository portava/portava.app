import React, { useState } from 'react';
import { Text, View } from 'react-native';
import type { LayoverPhraseSet } from '../../services/layover.ts'; import { phraseLanguage, phraseMeaning } from './layoverWords.ts'; import { tr } from '../../i18n/index.ts';
import { SmallButton } from '../ui/SmallButton.tsx';
import { space } from '../../theme/tokens.ts';
export function LayoverPhraseOptions({ set, airport }: { set: LayoverPhraseSet; airport?: string }) {
  const [language, choose] = useState(set.language);
  const options = set.languageOptions ?? [], current = options.find(o => o.language === language) ?? options[0];
  if (!current) return null;
  return <View testID="layover-phrase-language-options" style={{ gap: space.sm }}>
    {options.length > 1 ? <Text>{tr('layover.chooseLanguageOtherLocalLanguagesMay')}</Text> : null}
    {options.length > 1 ? options.map(o => <SmallButton key={o.language} label={phraseLanguage(o.language, o.languageName)} selected={o.language === current.language} onPress={() => choose(o.language)} testID={`layover-phrase-language-${o.language}`} />) : null}
    <Text>{tr('layover.phrasesIn', { languageName: phraseLanguage(current.language, current.languageName) })}</Text>
    {current.phrases.map(p => <View key={p.key} testID={`layover-cached-plan-phrase-${p.key}`}><Text>{p.local}</Text><Text>{phraseMeaning(p, airport)}</Text></View>)}
    {current.stops.map((s, i) => <View key={`${i}:${s.stopTitle}`}><Text>{s.stopTitle}</Text>{s.phrases.map(p => <View key={p.key} testID={`layover-stop-phrase-${i}-${p.key}`}><Text>{p.local}</Text><Text>{phraseMeaning(p, s.stopTitle)}</Text></View>)}</View>)}
    <Text>{tr('layover.placeNamesUnchangedNativeSpeakerReview')}</Text>
  </View>;
}
