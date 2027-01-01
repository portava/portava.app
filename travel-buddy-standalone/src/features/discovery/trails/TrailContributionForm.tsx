import React, { useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native'; import { Check } from 'lucide-react-native';
import { brand } from '../../../theme/brand.ts'; import { PickChip, Picks } from '../../../components/place/FormPage.tsx'; import { field, FieldInput } from '../../../components/ui/formKit.tsx';
import { SHEET_PAD, SheetButton, SheetFoot, SheetHeader, SheetMessage } from '../../../components/ui/SheetParts.tsx';
import { contributeToTrail, trailSourceFromLink, type ContributionResult } from './trailContribution.ts';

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
    if (!source) { setResult({ state: 'failed', detail: 'Paste a Rumazi link to a post, place, event, or route.' }); return; }
    pending.current = true; setBusy(true); setResult(null);
    try {
      const answer = await contribute(trailId, source, relationship);
      if (alive.current) setResult(answer);
    } catch {
      if (alive.current) setResult({ state: 'failed', detail: 'The contribution could not be confirmed. Please try again.' });
    } finally { pending.current = false; if (alive.current) setBusy(false); }
  };
  const succeeded = result?.state === 'added' || result?.state === 'suggested';
  return <View testID="trail-contribution-form">
    <SheetHeader title="Add to this Trail" onClose={onDone} closeLabel="Close" />
    {succeeded ? <SheetMessage icon={Check} title={result.state === 'added' ? 'Added to this Trail.' : 'Suggestion sent.'}
      text={result.state === 'added' ? undefined : 'It will appear after the content owner approves it.'} testID="trail-contribution-success" />
    : <View style={s.body}>
      <Text style={s.words}>Share a Rumazi post, place, event, or route. Suggestions for someone else's content need their approval.</Text>
      <FieldInput draft wrong={result?.state === 'failed'} value={link} onChangeText={setLink} editable={!busy} placeholder="Paste a Rumazi link" autoCapitalize="none" autoCorrect={false}
        keyboardType="url" returnKeyType="done" onSubmitEditing={() => { void submit(); }} accessibilityLabel="Rumazi content link" testID="trail-contribution-link" />
      {result?.state === 'failed' ? <Text style={field.error} accessibilityRole="alert" testID="trail-contribution-error">{result.detail}</Text> : null}
      <Picks>
        {(['primary', 'supporting'] as const).map((kind) => <PickChip radio key={kind} disabled={busy} on={relationship === kind} testID={`trail-contribution-${kind}`} onPress={() => setRelationship(kind)}
          label={kind === 'primary' ? 'Main feature' : 'Related recommendation'} />)}
      </Picks>
    </View>}
    <SheetFoot>
      {succeeded ? null : <SheetButton label={busy ? 'Sending…' : 'Add to Trail'} busy={busy} disabled={busy} testID="trail-contribution-submit" onPress={() => { void submit(); }} />}
      <SheetButton tone={succeeded ? 'ink' : 'quiet'} disabled={busy} testID="trail-contribution-close" onPress={onDone} label={succeeded ? 'Done' : 'Cancel'} />
    </SheetFoot>
  </View>;
}

const s = StyleSheet.create({
  body: { gap: 14, paddingHorizontal: SHEET_PAD, paddingBottom: 10 },
  words: { fontSize: 17, lineHeight: 24, letterSpacing: -0.3, color: brand.ink },
});
