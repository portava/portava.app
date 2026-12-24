import React, { useEffect, useRef, useState } from 'react';
import { View, Text, TextInput, Pressable } from 'react-native';
import { ds } from '../shared/discoveryStyles.ts';
import { contributeToTrail, trailSourceFromLink, type ContributionResult } from './trailContribution.ts'; import { ltrInput } from '../../../i18n/direction.ts'; import { tr } from '../../../i18n/index.ts';

export function TrailContributionForm({ trailId, onDone, contribute = contributeToTrail }: {
  trailId: string; onDone: () => void; contribute?: typeof contributeToTrail;
}) {
  const [link, setLink] = useState('');
  const [relationship, setRelationship] = useState<'primary' | 'supporting'>('supporting');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ContributionResult | null>(null);
  const pending = useRef(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const submit = async () => {
    if (pending.current) return;
    const source = trailSourceFromLink(link);
    if (!source) { setResult({ state: 'failed', detail: tr('gems.pastePortavaLinkPostPlaceEventRoute') }); return; }
    pending.current = true; setBusy(true); setResult(null);
    try {
      const answer = await contribute(trailId, source, relationship);
      if (alive.current) setResult(answer);
    } catch {
      if (alive.current) setResult({ state: 'failed', detail: tr('gems.theContributionCouldNotConfirmedPlease') });
    } finally { pending.current = false; if (alive.current) setBusy(false); }
  };
  const succeeded = result?.state === 'added' || result?.state === 'suggested';
  return <View testID="trail-contribution-form">
    <Text style={ds.heading}>{tr('gems.addToThisTrail')}</Text>
    {succeeded ? <Text style={ds.notice} testID="trail-contribution-success">
      {result.state === 'added' ? tr('gems.addedToThisTrail') : tr('gems.suggestionSentWillAppearAfterContent')}
    </Text> : <>
      <Text style={ds.notice}>{tr('gems.sharePortavaPostPlaceEventRouteSuggestions')}</Text>
      <TextInput value={link} onChangeText={setLink} editable={!busy} placeholder={tr('gems.pasteAPortavaLink')} autoCapitalize="none" autoCorrect={false}
        keyboardType="url" returnKeyType="done" onSubmitEditing={() => { void submit(); }} style={[ds.input, ltrInput()]} accessibilityLabel={tr('gems.portavaContentLink')} testID="trail-contribution-link" />
      <View style={ds.chips}>
        {(['primary', 'supporting'] as const).map((kind) => <Pressable key={kind} disabled={busy} style={[ds.ghost, relationship === kind && ds.ghostOn]}
          accessibilityRole="radio" accessibilityState={{ checked: relationship === kind }} testID={`trail-contribution-${kind}`} onPress={() => setRelationship(kind)}>
          <Text style={[ds.ghostText, relationship === kind && ds.ghostTextOn]}>{kind === 'primary' ? tr('gems.mainFeature') : tr('gems.relatedRecommendation')}</Text>
        </Pressable>)}
      </View>
      {result?.state === 'failed' ? <Text style={ds.notice} accessibilityRole="alert" testID="trail-contribution-error">{result.detail}</Text> : null}
      <Pressable style={ds.button} accessibilityRole="button" disabled={busy} accessibilityState={{ busy }} testID="trail-contribution-submit" onPress={() => { void submit(); }}>
        <Text style={ds.buttonText}>{busy ? tr('common.sending') : tr('gems.addToTrail')}</Text>
      </Pressable>
    </>}
    <Pressable style={ds.button} accessibilityRole="button" disabled={busy} testID="trail-contribution-close" onPress={onDone}>
      <Text style={ds.buttonText}>{succeeded ? tr('common.done') : tr('common.cancel')}</Text>
    </Pressable>
  </View>;
}
